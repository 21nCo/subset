import { randomBytes } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { TIMER_SCHEMA_VERSION, emptyStore, parseStore } from '@subset.dev/timer-core';

const TEMP_SUFFIX = /\.\d+\.[0-9a-f]{8}\.tmp$/;
const MARKS_VERSION = 1;
const PLAYS_VERSION = 1;
/** The parts of an alert a sink or a handler plays (alerts/process.mjs `playParts`). */
export const ALERT_PART = /^(notification|sound:[0-9]{1,2})$/;

const isTime = (value) => Number.isSafeInteger(value) && value >= 0;
const isMark = (mark) => typeof mark?.timerId === 'string' && isTime(mark.startedAt) && isTime(mark.base) && isTime(mark.through);
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isParts = (value) => Array.isArray(value) && value.every((part) => typeof part === 'string' && ALERT_PART.test(part));
const isAlert = (entry) =>
  typeof entry?.alertId === 'string' && isObject(entry.alert) && typeof entry.alert.timerId === 'string' && typeof entry.alert.kind === 'string' && isObject(entry.timer);
const isNameOrNull = (value) => value === null || (typeof value === 'string' && value.length <= 128);
/** `part → { pid, birth, boot, app? }`: the process playing each part (see `createPlayJournal`). */
const isRunning = (value) =>
  value === undefined ||
  (isObject(value) &&
    Object.entries(value).every(
      ([part, child]) =>
        ALERT_PART.test(part) &&
        isObject(child) &&
        Number.isSafeInteger(child.pid) &&
        child.pid > 0 &&
        isNameOrNull(child.birth) &&
        isNameOrNull(child.boot) &&
        (child.app === undefined || child.app === true)
    ));
/** The revision of a copy of an acknowledgement, its progress or a play (see `createPlayJournal`). */
const isRev = (value) => value === undefined || (Number.isSafeInteger(value) && value >= 0);
const isHandoff = (handoff) => isAlert(handoff) && (handoff.played === undefined || isParts(handoff.played)) && isRunning(handoff.started);
const isAcknowledged = (entry) => isHandoff(entry) && typeof entry.subscriberId === 'string' && isRev(entry.rev);
const isProgress = (entry) => typeof entry?.alertId === 'string' && isParts(entry.played) && isRunning(entry.started) && isRev(entry.rev);
const isPlay = (entry) =>
  isAlert(entry) &&
  isRev(entry.rev) &&
  (entry.subscriberId === undefined || typeof entry.subscriberId === 'string') &&
  Array.isArray(entry.keys) &&
  entry.keys.every((key) => typeof key === 'string') &&
  isParts(entry.played) &&
  isRunning(entry.running) &&
  typeof entry.finished === 'boolean';

function isCode(error, ...codes) {
  return error && codes.includes(error.code);
}

/** `state.json` was written by a newer Timer, so this one neither reads nor replaces it. */
export class StoreTooNewError extends Error {
  constructor(schemaVersion) {
    super(`The Timer data was saved by a newer version of Timer (schema version ${schemaVersion}; this version reads ${TIMER_SCHEMA_VERSION}). Update Timer to use it.`);
    this.name = 'StoreTooNewError';
    this.code = 'store_too_new';
  }
}

/** Throws `StoreTooNewError` when `value`, the content of `state.json`, has a schema version above the known one. */
export function refuseNewerStore(value) {
  const version = value?.schemaVersion;
  if (typeof version === 'number' && version > TIMER_SCHEMA_VERSION) throw new StoreTooNewError(version);
}

/** Writes all of `bytes`, as one write(2) may take only part of them, for example on a full disk. */
export function writeAll(fs, fd, bytes) {
  for (let offset = 0; offset < bytes.length;) {
    const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (typeof written !== 'number' || written <= 0) throw Object.assign(new Error('The file system took none of the remaining bytes.'), { code: 'EIO' });
    offset += written;
  }
}

function removeTemp(temp, fs) {
  try {
    fs.unlinkSync(temp);
  } catch {
    // The temp file is removed at the next start.
  }
}

/**
 * Writes `data` to a temp file beside `path`, fsyncs it, renames it over `path` and fsyncs the
 * directory, so a reader sees the old file or the new one, never a partial write. A failure before
 * the rename removes the temp file and throws, leaving `path` as it was. Once the rename succeeded
 * the new file is in place, so a failed directory fsync is logged rather than thrown.
 */
export function writeFileAtomic(path, data, { fs = nodeFs, log = () => {} } = {}) {
  const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      writeAll(fs, fd, Buffer.from(data, 'utf8'));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, path);
  } catch (error) {
    removeTemp(temp, fs);
    throw error;
  }
  try {
    syncDirectory(dirname(path), fs);
  } catch (error) {
    log(`${basename(path)} was replaced, but its directory could not be synced: ${error.message}`);
  }
}

function syncDirectory(directory, fs) {
  let fd;
  try {
    fd = fs.openSync(directory, 'r');
    fs.fsyncSync(fd);
  } catch (error) {
    // Some file systems cannot fsync a directory; the rename itself is still atomic.
    if (!isCode(error, 'EISDIR', 'EINVAL', 'EPERM', 'ENOTSUP', 'EBADF')) throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The daemon's persistent state in its data directory: `state.json` (the SET-74 store, schema
 * version 1), `scheduler.json` (for each running stretch, the time through which its alerts were
 * handled, the alerts handed to the alert handler that it has not yet acknowledged, and those it
 * acknowledged whose answer it may not have received, with the parts it started playing) and
 * `plays.json` (the play journal, see `createPlayJournal`). Only the daemon holding `daemon.lock`
 * creates one.
 */
export function createStateStore(paths, { fs = nodeFs, log = () => {}, now = Date.now } = {}) {
  /** Removes temp files a crash left between a write and its rename. */
  function removeLeftovers() {
    for (const name of fs.readdirSync(paths.dataDir)) {
      if (!TEMP_SUFFIX.test(name)) continue;
      const target = name.replace(TEMP_SUFFIX, '');
      if (![paths.state, paths.scheduler, paths.plays].some((path) => target === basename(path))) continue;
      try {
        fs.unlinkSync(join(paths.dataDir, name));
      } catch (error) {
        if (!isCode(error, 'ENOENT')) throw error;
      }
    }
  }

  function moveAside(reason) {
    const stamp = now();
    let target = join(paths.dataDir, `state.corrupt-${stamp}.json`);
    let suffix = 0;
    while (fs.existsSync(target)) {
      suffix += 1;
      target = join(paths.dataDir, `state.corrupt-${stamp}-${suffix}.json`);
    }
    fs.renameSync(paths.state, target);
    log(`state.json could not be read (${reason}); moved it to ${basename(target)} and started with no timers.`);
  }

  /**
   * Reads the store. A missing file is an empty store; an unreadable one is moved aside first. One
   * with a newer schema version is left as it is and throws `StoreTooNewError`.
   */
  function load() {
    removeLeftovers();
    let text;
    try {
      text = fs.readFileSync(paths.state, 'utf8');
    } catch (error) {
      if (isCode(error, 'ENOENT')) return emptyStore();
      throw error;
    }
    let value;
    try {
      value = JSON.parse(text);
    } catch (error) {
      moveAside(`invalid JSON: ${error.message}`);
      return emptyStore();
    }
    refuseNewerStore(value);
    const parsed = parseStore(value);
    if (!parsed.ok) {
      moveAside(parsed.error.message);
      return emptyStore();
    }
    return parsed.store;
  }

  function save(store) {
    writeFileAtomic(paths.state, `${JSON.stringify(store)}\n`, { fs, log });
  }

  /** The scheduler's marks (see `createScheduler`), or null when unknown. */
  function loadMarks() {
    let value;
    try {
      value = JSON.parse(fs.readFileSync(paths.scheduler, 'utf8'));
    } catch (error) {
      if (!isCode(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error;
      return null;
    }
    if (value?.version !== MARKS_VERSION || !Array.isArray(value.marks)) return null;
    return value.marks.filter(isMark);
  }

  /**
   * The alert checkpoint `saveMarks` recorded (see `createAlertHandlers`): `{ handoffs, acknowledged,
   * plays }`, each empty when unknown; `plays` is the copy of the play journal it carried.
   */
  function loadAlerts() {
    let value;
    try {
      value = JSON.parse(fs.readFileSync(paths.scheduler, 'utf8'));
    } catch (error) {
      if (!isCode(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error;
      return { handoffs: [], acknowledged: [], plays: [] };
    }
    const list = (key, valid) => (value?.version === MARKS_VERSION && Array.isArray(value[key]) ? value[key].filter((item) => valid(item)) : []);
    return { handoffs: list('handoffs', isHandoff), acknowledged: list('acknowledged', isAcknowledged), plays: list('plays', isPlay) };
  }

  /**
   * Saves the marks and, in the same write, the alert checkpoint: handoffs, remembered
   * acknowledgements and the play journal while `plays.json` cannot be written.
   */
  function saveMarks(marks, { handoffs = [], acknowledged = [], plays = [] } = {}) {
    const value = { version: MARKS_VERSION, marks };
    if (handoffs.length) value.handoffs = handoffs;
    if (acknowledged.length) value.acknowledged = acknowledged;
    if (plays.length) value.plays = plays;
    writeFileAtomic(paths.scheduler, `${JSON.stringify(value)}\n`, { fs, log });
  }

  /**
   * The play journal (see `createPlayJournal`): `{ plays, progress }`, each empty when the file is
   * missing or unreadable.
   */
  function loadPlays() {
    let value;
    try {
      value = JSON.parse(fs.readFileSync(paths.plays, 'utf8'));
    } catch (error) {
      if (!isCode(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error;
      if (error instanceof SyntaxError) log(`plays.json could not be read (${error.message}); no play is resumed.`);
      return { plays: [], progress: [] };
    }
    const list = (key, valid) => (value?.version === PLAYS_VERSION && Array.isArray(value[key]) ? value[key].filter((item) => valid(item)) : []);
    return { plays: list('plays', isPlay), progress: list('progress', isProgress) };
  }

  function savePlays(plays, progress = []) {
    const value = { version: PLAYS_VERSION, plays };
    if (progress.length) value.progress = progress;
    writeFileAtomic(paths.plays, `${JSON.stringify(value)}\n`, { fs, log });
  }

  return { load, save, loadMarks, loadAlerts, saveMarks, loadPlays, savePlays };
}
