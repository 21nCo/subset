// The Chrome meeting page and the session together, on a fake Playwright page: no browser and no meeting.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ChromeMeetingPage } from '../dist/chrome.js';
import { isMinutesEvent, parseMeetingLink, runMeetingSession } from '../dist/index.js';

const RECORDER = '1000.5-recorder';
const never = () => new Promise(() => {});

/** A page whose bindings the test calls as the page's own scripts would. An end screen shows only after `showEndScreen()`. */
function fakePage() {
  const bindings = new Map();
  const mainFrame = {};
  let showEndScreen;
  const endScreen = new Promise((resolve) => { showEndScreen = () => resolve({}); });
  return {
    showEndScreen,
    call: (name, ...args) => bindings.get(name)(...args),
    exposeFunction: async (name, fn) => { bindings.set(name, fn); },
    exposeBinding: async (name, fn) => { bindings.set(name, (...args) => fn({ frame: mainFrame }, ...args)); },
    mainFrame: () => mainFrame,
    addInitScript: async () => {},
    evaluate: async (expression) => (expression.includes('.start()') ? RECORDER : expression.includes('.stop()')),
    isClosed: () => false,
    waitForSelector: (_selector, { timeout }) => (timeout
      ? Promise.race([endScreen, new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('Timeout')), timeout).unref(); })])
      : endScreen),
    waitForEvent: never,
  };
}

/** Runs a session; `inMeeting(page)` runs once the bot is in the meeting and has recorded "audio". */
async function run(t, inMeeting, captureOptions, signal) {
  const root = await mkdtemp(path.join(tmpdir(), 'minutes-chrome-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const page = fakePage();
  const adapter = { endSelectors: ['.ended'], leaveSelectors: [], join: async () => {} };
  const context = { grantPermissions: async () => {}, close: async () => {} };
  const events = [];
  const result = await runMeetingSession({
    link: parseMeetingLink('https://zoom.us/j/1234567890').link,
    displayName: 'Test', outputDirectory: path.join(root, 'out'), profileDirectory: path.join(root, 'profile'),
    driver: { open: async ({ log }) => new ChromeMeetingPage(adapter, page, context, undefined, log, async () => {}, captureOptions) },
    // Long enough for the 5 s a new document has to show an end screen; a session that misses the failure ends as `time_limit`.
    maxDurationMs: 15_000,
    signal,
    emit: (event) => {
      events.push(event);
      if (event.type !== 'state' || event.state !== 'in_meeting') return;
      page.call('__minutesAudioTrack__');
      page.call('__minutesAudioChunk__', Buffer.from('audio').toString('base64'));
      setTimeout(() => inMeeting(page), 20);
    },
  });
  for (const event of events) assert.equal(isMinutesEvent(event), true, JSON.stringify(event));
  return { events, result };
}

/** The session failed with one error, and the file still holds what was recorded before. */
async function assertFailedWithPartialFile({ events, result }, message) {
  assert.deepEqual([result.state, result.reason, result.error?.code], ['failed', 'failed', 'capture_failed']);
  assert.match(result.error.message, message);
  assert.equal(events.filter((event) => event.type === 'error').length, 1);
  assert.deepEqual([events.at(-1).type, events.at(-1).reason, events.at(-1).bytes], ['ended', 'failed', 5]);
  assert.equal(await readFile(result.path, 'utf8'), 'audio');
}

test('a meeting page that reloads after the join ends the session as failed and keeps the partial file', async (t) => {
  const outcome = await run(t, (page) => page.call('__minutesAudioDocument__', '2000-reloaded'));
  await assertFailedWithPartialFile(outcome, /page reloaded after the bot joined/);
});

/** Opens a real file whose second write fails as on a full disk: `fail` gets the function that lets it fail. */
function fullDisk(fail) {
  const disk = { writes: 0 };
  disk.openStream = (file) => fs.createWriteStream(file, {
    fs: {
      open: fs.open,
      close: fs.close,
      write: (...args) => {
        disk.writes += 1;
        if (disk.writes > 1) fail(() => args.at(-1)(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })));
        else fs.write(...args);
      },
    },
  });
  return disk;
}

test('a full disk ends the session as failed at the first failed write and keeps the partial file', async (t) => {
  const disk = fullDisk((failWrite) => failWrite());
  const started = Date.now();
  const outcome = await run(t, (page) => page.call('__minutesAudioChunk__', Buffer.from('more').toString('base64')), { openStream: disk.openStream });
  await assertFailedWithPartialFile(outcome, /^The disk is full/);
  assert.equal(disk.writes, 2);
  assert.ok(Date.now() - started < 5_000, 'the session ends at the failed write, not at its time limit');
});

test('a stop right after a reload, before the page is judged, is a failure and not a success', async (t) => {
  const stop = new AbortController();
  const outcome = await run(t, (page) => { page.call('__minutesAudioDocument__', '2000-reloaded'); stop.abort(); }, undefined, stop.signal);
  await assertFailedWithPartialFile(outcome, /page reloaded after the bot joined/);
});

test('a meeting whose end screen is a new document ends as a success', async (t) => {
  const { result } = await run(t, (page) => {
    page.call('__minutesAudioDocument__', '2000-end-screen');
    // The new document never recorded, so it answers `idle`.
    page.evaluate = async () => 'idle';
    page.showEndScreen();
  });
  assert.deepEqual([result.state, result.reason, result.bytes, result.error], ['ended', 'meeting_ended', 5, null]);
});

test('a last write that fails after a reload is reported too, with the reload', async (t) => {
  // The reload is known first; the write under way then fails while the file is being closed.
  let failWrite;
  const { openStream } = fullDisk((fail) => { failWrite = fail; });
  const { events, result } = await run(t, (page) => {
    page.evaluate = async () => { setTimeout(failWrite, 20); return 'idle'; };
    page.call('__minutesAudioChunk__', Buffer.from('more').toString('base64'));
    page.call('__minutesAudioDocument__', '2000-reloaded');
  }, { openStream });
  const errors = events.filter((event) => event.type === 'error').map((event) => event.message);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^The meeting page reloaded after the bot joined, so the recording stopped there\.$/);
  // The app and `status` show the last error, so it names both causes.
  assert.match(errors[1], /^The meeting page reloaded .* may also be incomplete \(5 bytes saved\): The disk is full/);
  assert.deepEqual([result.state, result.reason, result.error.code, result.error.message], ['failed', 'failed', 'capture_failed', errors[1]]);
  assert.equal(await readFile(result.path, 'utf8'), 'audio');
});

test('a file that never closes ends the session as failed in time and keeps the file', async (t) => {
  // A network drive that takes the last write and then hangs while the file is being closed.
  let finishClose;
  const openStream = (file) => fs.createWriteStream(file, {
    fs: { open: fs.open, write: fs.write, close: (fd, done) => { finishClose = () => fs.close(fd, done); } },
  });
  const { events, result } = await run(t, (page) => page.showEndScreen(), { openStream, closeTimeoutMs: 50 });
  assert.deepEqual([result.state, result.reason, result.error.code], ['failed', 'failed', 'capture_failed']);
  assert.equal(result.error.message, 'The recording\'s file could not be checked, so it may be incomplete: The file could not be closed in time.');
  assert.deepEqual([events.at(-1).type, events.at(-1).path], ['ended', result.path]);
  assert.equal(await readFile(result.path, 'utf8'), 'audio');
  await new Promise((resolve) => { finishClose(); setImmediate(resolve); });
});
