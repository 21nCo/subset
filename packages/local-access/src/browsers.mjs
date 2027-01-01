// "Use this browser": a page that was opened by its plain address asks to be let in, the person allows it once in a
// window of the system, and that browser has a cookie and a page key of its own. The link that the program itself opens
// (links.mjs) lets a browser in without the question.
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { isRecord, readStateFile, writeStateFile } from './state-files.mjs';

const MAX_BROWSERS = 20;
const MINUTE = 60_000;
const secret = () => randomBytes(32).toString('base64url');
const digest = (value) => createHash('sha256').update(value).digest();
// Digests have one length, so the comparison takes the same time whatever was sent.
const matches = (value, expected) => typeof value === 'string' && timingSafeEqual(digest(value), expected);

/**
 * Whether a browser stays allowed after the program stops, and so may be written to disk. This is the only place that
 * says so, and for now none does: every browser is allowed until the program stops.
 */
export const outlivesProgram = () => false;

// Browsers share cookies between the ports of 127.0.0.1, so that name carries the port. The https name has one owner.
export const cookieName = (cookie, https, port) => (https ? `__Host-${cookie}` : `${cookie}_${port}`);

/** What a browser calls itself in its brand list, `Sec-CH-UA`. "Chromium" alone is the engine of many. */
const BRANDS = { 'Microsoft Edge': 'Edge', Brave: 'Brave', 'Google Chrome': 'Chrome' };
// Safari's full user agent is also sent by other WebKit browsers. A Chrome user agent likewise identifies
// an engine rather than a browser. Edge and Opera add a distinct token, and Firefox has its own form.
const MARKS = [[/ Edg\/[\d.]+$/, 'Edge'], [/ OPR\/[\d.]+/, 'Opera'], [/^Mozilla\/5\.0 \([^()]*; rv:[\d.]+\) Gecko\/[\d.]+ Firefox\/[\d.]+$/, 'Firefox']];
/**
 * The name of the browser a request comes from, when it says its own name, or null: a guess would name another browser.
 * Nothing of the request's own text is ever shown.
 */
export function browserName({ 'sec-ch-ua': list, 'user-agent': userAgent } = {}) {
  const brands = typeof list === 'string' ? [...list.matchAll(/"([^"\\]*)"\s*;\s*v=/g)].map(([, brand]) => brand) : [];
  const brand = Object.keys(BRANDS).find((item) => brands.includes(item));
  return brand ? BRANDS[brand] : MARKS.find(([mark]) => typeof userAgent === 'string' && mark.test(userAgent))?.[1] ?? null;
}

const known = [...Object.values(BRANDS), ...MARKS.map(([, name]) => name), 'Safari', null];
const time = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 8.64e15;
const validRow = (row) => isRecord(row) && typeof row.id === 'string' && /^[\da-f-]{36}$/.test(row.id) && known.includes(row.name)
  && time(row.addedAt) && time(row.lastUsedAt) && [row.cookieDigest, row.keyDigest].every((item) => typeof item === 'string' && /^[\w-]{43}$/.test(item));
// Version 1 had names that were guessed.
const validFile = (value) => isRecord(value) && [1, 2].includes(value.schemaVersion) && Array.isArray(value.browsers) && value.browsers.length <= MAX_BROWSERS && value.browsers.every(validRow);

/**
 * The browsers that are let in; `cookie` is the program's cookie name. Digests only are kept, and only those of lasting ones are written to `file`.
 * Only one server uses a data folder at a time, so what is in memory is right.
 */
export function createBrowsers({ file, cookie: base, now = Date.now, restoreMs = 15_000 }) {
  const records = new Map();
  const removed = new Map();
  let writing = Promise.resolve();
  let savedAt = 0;
  /** The file may still name a browser that is out. */
  let stale = false;
  /** The whole list goes. In a folder where nothing can be deleted it is emptied in its place, and an empty one lets nobody in. A file that also has another name is not only the list, and stays as it is. */
  const drop = () => rm(file, { force: true }).catch(async (error) => {
    if (!constants.O_NOFOLLOW) throw error;
    const handle = await open(file, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.nlink !== 1) throw error;
      await handle.truncate(0);
    } finally { await handle.close(); }
  });
  /**
   * Writes the list. With `out` a browser was put out, which must not come back with the next start: without its new list
   * the whole file goes. False when it went, and an error when it could not even go. It is then tried again later.
   */
  function save(out = false) {
    writing = writing.catch(() => {}).then(async () => {
      savedAt = now();
      stale ||= out;
      let saved = true;
      try { await write(); }
      catch (error) {
        if (!stale) throw error;
        await drop();
        saved = false;
      }
      stale = false;
      return saved;
    });
    return writing;
  }
  async function write() {
    const lasting = [...records.values()].filter((record) => record.lasting);
    if (!lasting.length) { await rm(file, { force: true }); return; }
    await writeStateFile(file, JSON.stringify({ schemaVersion: 2, browsers: lasting.map(({ id, name, addedAt, lastUsedAt, cookieDigest, keyDigest }) =>
      ({ id, name, addedAt, lastUsedAt, cookieDigest: cookieDigest.toString('base64url'), keyDigest: keyDigest.toString('base64url') })) }) + '\n');
  }
  function forget(id) { clearTimeout(removed.get(id)?.timer); removed.delete(id); }
  return {
    /**
     * Once at the start: true when browsers stay allowed, false when they may not any more, and what an earlier start kept
     * is deleted. Undefined when Devroll gave no answer this time: the kept ones are not used, but stay for the next start.
     */
    async settle(lasting) {
      if (lasting === undefined) return;
      if (!lasting) { await rm(file, { force: true }); return; }
      const read = await readStateFile(file, validFile);
      if (read.state === 'unreadable') await drop();
      if (read.state !== 'ok') return;
      for (const row of read.value.browsers) {
        records.set(row.id, { ...row, name: read.value.schemaVersion === 1 || row.name === 'Safari' ? null : row.name, lasting: true, https: true, cookieDigest: Buffer.from(row.cookieDigest, 'base64url'), keyDigest: Buffer.from(row.keyDigest, 'base64url') });
      }
      // A list that nothing can change may name one that was put out before, and could never lose one.
      await save(true).catch(() => { records.clear(); });
    },
    /** Lets a browser in. The cookie's value and the page's key are given out here only. */
    async add({ name, https, lasting }) {
      let evictedLasting = false;
      while (records.size >= MAX_BROWSERS) {
        const oldest = [...records.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
        evictedLasting ||= oldest.lasting;
        records.delete(oldest.id);
      }
      const id = randomUUID();
      const cookie = secret();
      const key = secret();
      const record = { id, name, https, lasting, addedAt: now(), lastUsedAt: now(), cookieDigest: digest(cookie), keyDigest: digest(key) };
      records.set(id, record);
      // One that cannot be written is let in all the same, until the program stops.
      if ((lasting || evictedLasting) && !await save(evictedLasting).catch(() => false)) record.lasting = false;
      return { id, cookie, key, lasting: record.lasting };
    },
    /** The id of the browser whose cookie AND page key a request carries, or null. `name` is what it calls itself now. */
    accepts(header, sentKey, { https, port, name = null }) {
      if (typeof header !== 'string' || typeof sentKey !== 'string') return null;
      const prefix = `${cookieName(base, https, port)}=`;
      const cookies = header.split(';').map((part) => part.trim()).filter((part) => part.startsWith(prefix)).map((part) => part.slice(prefix.length));
      for (const record of records.values()) {
        if (record.https !== https || !matches(sentKey, record.keyDigest) || !cookies.some((cookie) => matches(cookie, record.cookieDigest))) continue;
        record.lastUsedAt = now();
        record.name = name ?? record.name;
        if ((record.lasting || stale) && now() - savedAt >= MINUTE) save().catch(() => {});
        return record.id;
      }
      return null;
    },
    list: () => [...records.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt).map(({ id, name, addedAt, lastUsedAt }) =>
      ({ id, name, addedAt: new Date(addedAt).toISOString(), lastUsedAt: new Date(lastUsedAt).toISOString() })),
    /** They are out before this returns; the promise is for the file, and for `settled`, what they had begun. Undo counts from then. */
    async remove(ids, settled) {
      const out = ids.filter((id) => records.has(id));
      const entries = out.map((id) => [id, { record: records.get(id), at: now() }]);
      for (const [id, entry] of entries) { removed.set(id, entry); records.delete(id); }
      try {
        if (entries.some(([, { record }]) => record.lasting)) await save(true);
        await settled?.();
      } finally {
        for (const [id, entry] of entries) {
          if (removed.get(id) !== entry) continue;
          entry.at = now();
          entry.timer = setTimeout(() => forget(id), restoreMs);
          entry.timer.unref?.();
        }
      }
      return out;
    },
    /** Undo: puts back what was removed a moment ago. */
    async restore(ids) {
      for (const [id, { at, timer }] of removed) if (timer && now() - at > restoreMs) forget(id);
      const back = [];
      for (const id of ids) {
        const entry = removed.get(id);
        if (!entry?.timer || records.size >= MAX_BROWSERS) continue;
        const { record } = entry;
        records.set(id, record);
        forget(id);
        back.push(record);
      }
      if (back.some((record) => record.lasting) && !await save().catch(() => false)) for (const record of back) record.lasting = false;
      return back.map(({ id }) => id);
    },
    close: () => writing.catch(() => {}).then(() => stale ? save().catch(() => {}) : undefined),
  };
}

/**
 * The requests of pages without a session. Any program of this computer can make one, so a request gives nothing by
 * itself: the person has to allow it, and only the one who asked, who has the request's secret, gets the answer.
 * `name` is null for a browser that does not say its own. `confirm({ name, number, signal })` shows the window and gives 'yes', 'no', 'late' or 'unavailable'.
 * One window is open at a time, others wait in line; its time starts when it opens.
 */
export function createRequests({ confirm, now = Date.now, windowMs = 2 * MINUTE, pauseMs = 10 * MINUTE, maxWaiting = 3, maxWindows = 8, drawNumber = randomInt }) {
  const requests = new Map();
  // A suspended page can still display a number after its request is gone.
  const usedNumbers = new Set();
  const numberCount = 10_000;
  let line = [];
  let current = null;
  let windows = [];
  let refusals = 0;
  let pausedUntil = 0;
  let closed = false;
  const FORGET_MS = MINUTE;
  const SEEN_MS = 70_000; // A page in the background asks once a minute at least.

  function forget(request) {
    clearTimeout(request.timer);
    request.controller?.abort();
    requests.delete(request.id);
    line = line.filter((item) => item !== request);
    if (current === request) { current = null; next(); }
  }
  function finish(request, state) {
    if (current !== request) return;
    clearTimeout(request.timer);
    request.controller.abort();
    request.state = state;
    request.timer = setTimeout(() => forget(request), FORGET_MS);
    request.timer.unref?.();
    if (state === 'yes') refusals = 0;
    if (['no', 'late'].includes(state) && ++refusals >= 3) pause(now() + pauseMs);
    current = null;
    next();
  }
  function pause(until) {
    refusals = 0;
    pausedUntil = until;
    for (const request of line) request.state = 'paused';
    line = [];
  }
  function show(request) {
    windows = windows.filter((at) => now() - at < pauseMs);
    windows.push(now());
    const controller = new AbortController();
    request.controller = controller;
    const { name, number } = request;
    // An answer counts only for the window that is open now: not after its time, and not from one that was replaced.
    // The end of its time can be reported late, so a yes is held against the deadline itself.
    const answered = (state) => { if (request.controller === controller && !controller.signal.aborted) finish(request, state === 'yes' && now() >= request.deadline ? 'late' : state); };
    Promise.resolve().then(() => confirm({ name, number, signal: controller.signal }))
      .then((answer) => answered(['yes', 'late', 'unavailable'].includes(answer) ? answer : 'no'), () => answered('no'));
  }
  const tooMany = () => windows.filter((at) => now() - at < pauseMs).length >= maxWindows;
  function next() {
    while (!current && line.length) {
      if (tooMany()) { pause(windows[0] + pauseMs); return; }
      const request = line.shift();
      if (now() - request.seenAt > SEEN_MS) { forget(request); continue; }
      current = request;
      usedNumbers.add(Number(request.number));
      request.state = 'waiting';
      request.deadline = now() + windowMs;
      request.timer = setTimeout(() => finish(request, 'late'), windowMs);
      show(request);
    }
  }
  const find = (id, sent) => { const request = requests.get(id); return request && matches(sent, request.secretDigest) ? request : null; };
  const paused = () => ({ state: 'paused', retryAt: new Date(pausedUntil).toISOString() });

  return {
    open({ name }) {
      if (closed || usedNumbers.size + line.length === numberCount) return { state: 'unavailable' };
      if (now() < pausedUntil) return paused();
      if (!current && tooMany()) { pause(windows.find((at) => now() - at < pauseMs) + pauseMs); return paused(); }
      if (line.length >= maxWaiting) return { state: 'full' };
      let number = drawNumber(numberCount);
      while (usedNumbers.has(number) || line.some((request) => Number(request.number) === number)) {
        number = (number + 1) % numberCount;
      }
      const given = secret();
      const request = { id: randomUUID(), name, number: String(number).padStart(4, '0'), secretDigest: digest(given), state: 'queued', seenAt: now(), shown: 0 };
      requests.set(request.id, request);
      line.push(request);
      next();
      return { id: request.id, number: request.number, secret: given, state: request.state };
    },
    /** What became of a request, or null for an unknown one. A final answer is given once; 'yes' comes with the browser's name, or null. */
    answer(id, sent) {
      const request = find(id, sent);
      if (!request) return null;
      request.seenAt = now();
      const { state, name } = request;
      if (['waiting', 'queued'].includes(state)) return { state };
      forget(request);
      return state === 'yes' ? { state, name } : state === 'paused' ? paused() : { state };
    },
    /** Opens the window again, in front, with the same number and what is left of the time. */
    show(id, sent) {
      const request = find(id, sent);
      if (!request) return null;
      if (request === current && request.shown < 3 && !tooMany()) {
        request.shown++;
        request.controller.abort();
        show(request);
      }
      return { state: request.state };
    },
    cancel(id, sent) { const request = find(id, sent); if (request) forget(request); return !!request; },
    /** The program stops: every window goes away and nothing is let in any more. */
    close() { closed = true; line = []; for (const request of [...requests.values()]) forget(request); },
  };
}
