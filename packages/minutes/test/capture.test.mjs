import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { Writable } from 'node:stream';
import { CAPTURE_INIT_SCRIPT, installAudioCapture, watchRecorderDocument } from '../dist/audio/capture.js';
import { EventEmitter } from 'node:events';

/** A page stand-in: records the exposed bindings and answers the two evaluate calls the capture makes. */
function fakePage() {
  const bindings = new Map();
  const mainFrame = { name: 'main' };
  const page = {
    bindings,
    closed: false,
    exposeFunction: async (name, fn) => { bindings.set(name, fn); },
    // A binding is called from the main frame unless a test calls `raw:<name>` with another source.
    exposeBinding: async (name, fn) => {
      bindings.set(name, (...args) => fn({ frame: mainFrame }, ...args));
      bindings.set(`raw:${name}`, fn);
    },
    mainFrame: () => mainFrame,
    addInitScript: async () => {},
    // start() answers with the recorder's document id; stop() with whether every slice was delivered.
    evaluate: async (expression) => (expression.includes('.start()') ? '1000.5-recorder' : expression.includes('.stop()')),
    isClosed: () => page.closed,
  };
  return page;
}

const installed = new Map();

/** `installAudioCapture`, remembered by its file so the test's teardown (see `setup`) stops it and closes that file. */
async function install(page, outputPath, options) {
  const capture = await installAudioCapture(page, outputPath, options);
  installed.set(outputPath, capture);
  return capture;
}

/** A begun capture with one remote track and one delivered slice. */
async function begunCapture(page, outputPath) {
  const capture = await install(page, outputPath);
  await capture.begin();
  await page.bindings.get('__minutesAudioTrack__')();
  await page.bindings.get('__minutesAudioChunk__')(Buffer.from('audio').toString('base64'));
  return capture;
}

async function setup(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'minutes-capture-'));
  const outputPath = path.join(directory, 'recording.webm');
  t.after(async () => {
    // A test that already stopped its capture, or broke it on purpose, gets the same answer again; only the closed file matters.
    await installed.get(outputPath)?.stop().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(outputPath, '');
  return outputPath;
}

test('a recording with no remote audio track fails as capture_failed and keeps the file', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  await capture.begin();
  await page.bindings.get('__minutesAudioChunk__')(Buffer.from('silence').toString('base64'));
  await assert.rejects(capture.stop(), (error) => error.code === 'capture_failed' && /No participant audio/.test(error.message));
  assert.equal(await readFile(outputPath, 'utf8'), 'silence');
});

test('a recording with a connected remote track returns its size', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  await capture.begin();
  await page.bindings.get('__minutesAudioTrack__')();
  await page.bindings.get('__minutesAudioChunk__')(Buffer.from('audio').toString('base64'));
  assert.equal(await capture.stop(), 5);
});

test('a page that closed before stop is an incomplete recording, not a success', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await begunCapture(page, outputPath);
  page.closed = true;
  await assert.rejects(capture.stop(), (error) => error.code === 'capture_failed' && /did not hand over/.test(error.message));
  assert.equal(await readFile(outputPath, 'utf8'), 'audio');
});

test('a page that closes while stop is pending is an incomplete recording', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await begunCapture(page, outputPath);
  page.evaluate = async () => { page.closed = true; throw new Error('Target page, context or browser has been closed'); };
  await assert.rejects(capture.stop(), (error) => error.code === 'capture_failed');
});

/** Resolves to 'pending' when `promise` has not settled after the current I/O turn. */
const settled = (promise) => Promise.race([promise.then(() => 'settled'), new Promise((resolve) => setImmediate(() => resolve('pending')))]);

test('a healthy recording never reports a failure', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await begunCapture(page, outputPath);
  assert.equal(await settled(capture.failed), 'pending');
  assert.equal(await capture.stop(), 5);
  assert.equal(await settled(capture.failed), 'pending');
});

test('the first failed write reports capture_failed at once, and stop fails with it', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  // A file stream whose writes fail, as on a full disk.
  const openStream = () => {
    const stream = new Writable({ write: (_chunk, _encoding, done) => done(new Error('test-disk-full')) });
    setImmediate(() => stream.emit('open'));
    return stream;
  };
  const capture = await install(page, outputPath, { openStream });
  await capture.begin();
  await page.bindings.get('__minutesAudioTrack__')();
  await page.bindings.get('__minutesAudioChunk__')(Buffer.from('audio').toString('base64'));
  const failure = await capture.failed;
  assert.equal(failure.code, 'capture_failed');
  assert.match(failure.message, /could not be written to disk, so it stopped there: test-disk-full/);
  // Later slices are dropped rather than buffered for a file that cannot be written.
  await page.bindings.get('__minutesAudioChunk__')(Buffer.from('more').toString('base64'));
  await assert.rejects(capture.stop(), (error) => error.code === 'capture_failed' && /test-disk-full/.test(error.message));
});

test('a recording marked broken (a new meeting document) fails at once and on stop, keeping the file', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await begunCapture(page, outputPath);
  capture.fail('The meeting page loaded a new document after the bot joined.');
  capture.fail('A second reason is ignored.');
  const failure = await capture.failed;
  assert.deepEqual([failure.code, failure.message], ['capture_failed', 'The meeting page loaded a new document after the bot joined.']);
  await assert.rejects(capture.stop(), (error) => error === failure);
  assert.equal(await readFile(outputPath, 'utf8'), 'audio');
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A begun capture on a fake page whose `waitForSelector` finds an end screen only when `page.endScreen` is set. */
async function watchedCapture(t) {
  const outputPath = await setup(t);
  const page = fakePage();
  page.endScreen = false;
  page.waitForSelector = async () => { if (!page.endScreen) throw new Error('Timeout'); return {}; };
  const capture = await begunCapture(page, outputPath);
  const failures = [];
  const realFail = capture.fail;
  capture.fail = (message) => { failures.push(message); realFail(message); };
  const documentReports = (id) => page.bindings.get('__minutesAudioDocument__')(id);
  return { page, capture, failures, documentReports };
}

test('another document reporting after the join fails the recording; the recorder\'s own document does not', async (t) => {
  const { capture, failures, documentReports } = await watchedCapture(t);
  watchRecorderDocument({ waitForSelector: async () => { throw new Error('Timeout'); } }, capture, ['.ended'], 10);
  // The recorder's own document reporting late (its report raced the join) is not a new document.
  await documentReports('1000.5-recorder');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(failures, []);
  await documentReports('2000-replacement');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /reloaded after the bot joined, so the recording stopped there/);
  // One new document is enough: a later one is not judged again.
  await documentReports('3000-later');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(failures.length, 1);
});

test('a new document that shows the meeting-ended screen within the grace period is the end, not a failure', async (t) => {
  const { page, capture, failures, documentReports } = await watchedCapture(t);
  page.endScreen = true;
  watchRecorderDocument(page, capture, ['.ended'], 10);
  await documentReports('2000-replacement');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(failures, []);
});

test('the end-screen wait is bounded by the grace period, and a stop during it reports nothing', async (t) => {
  // A selector wait that never settles (Playwright treats timeout 0 as no limit) still ends at the grace period.
  const hung = await watchedCapture(t);
  hung.page.waitForSelector = () => new Promise(() => {});
  watchRecorderDocument(hung.page, hung.capture, ['.ended'], 20);
  await hung.documentReports('2000-replacement');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(hung.failures.length, 1);

  const stopping = await watchedCapture(t);
  stopping.page.waitForSelector = () => new Promise(() => {});
  const stop = watchRecorderDocument(stopping.page, stopping.capture, ['.ended'], 20);
  await stopping.documentReports('2000-replacement');
  await tick();
  stop();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(stopping.failures, []);
});

test('documents that report before the recorder starts are ignored', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  let calls = 0;
  capture.onOtherDocument(() => { calls += 1; });
  await page.bindings.get('__minutesAudioDocument__')('500-joinflow');
  assert.equal(calls, 0);
  await capture.begin();
  await page.bindings.get('__minutesAudioDocument__')('2000-replacement');
  assert.equal(calls, 1);
});

test('a document reported from an embedded frame is ignored', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await begunCapture(page, outputPath);
  let calls = 0;
  capture.onOtherDocument(() => { calls += 1; });
  await page.bindings.get('raw:__minutesAudioDocument__')({ frame: { name: 'iframe' } }, '2000-replacement');
  assert.equal(calls, 0);
});

test('a replacement document that reports while the recorder starts, before anyone listens, is not lost', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  const report = page.bindings.get('__minutesAudioDocument__');
  // The replacement reports while start() is still answering for the original document.
  page.evaluate = async (expression) => {
    // After the start, the page answers that the replacement is the current document.
    if (expression.includes('.id()')) return '2000-replacement';
    if (!expression.includes('.start()')) return true;
    await report('2000-replacement');
    return '1000.5-recorder';
  };
  await capture.begin();
  let calls = 0;
  capture.onOtherDocument(() => { calls += 1; });
  await tick();
  assert.equal(calls, 1);
});

test('an earlier document that reports while the recorder starts in its replacement is not an interruption', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  const report = page.bindings.get('__minutesAudioDocument__');
  // The join flow's last document reports late, while start() runs in the meeting document that replaced it.
  page.evaluate = async (expression) => {
    // The recorder's document is still current: the report during the start was a late one.
    if (expression.includes('.id()')) return '1000.5-recorder';
    if (!expression.includes('.start()')) return true;
    await report('500-joinflow');
    return '1000.5-recorder';
  };
  await capture.begin();
  let calls = 0;
  capture.onOtherDocument(() => { calls += 1; });
  // The same late report delivered again after the start is still not new.
  await report('500-joinflow');
  await tick();
  assert.equal(calls, 0);
  await report('2000-replacement');
  assert.equal(calls, 1);
});

test('after the start a new document counts whatever its time origin, so a clock set back cannot hide it', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  const report = page.bindings.get('__minutesAudioDocument__');
  await report('500-joinflow');
  await capture.begin();
  let calls = 0;
  capture.onOtherDocument(() => { calls += 1; });
  // A document seen before the start, reporting again, is not new.
  await report('500-joinflow');
  assert.equal(calls, 0);
  // The clock went back: the reload's origin is earlier than the recorder's, and it still counts.
  await report('900-reloaded');
  assert.equal(calls, 1);
});

test('a reload during the start is caught by asking the page, even when its id looks older', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  const report = page.bindings.get('__minutesAudioDocument__');
  // The clock was set back before the reload, so the replacement's id sorts before the recorder's.
  page.evaluate = async (expression) => {
    if (expression.includes('.id()')) return '900-reloaded';
    if (!expression.includes('.start()')) return true;
    await report('900-reloaded');
    return '1000.5-recorder';
  };
  await capture.begin();
  let calls = 0;
  capture.onOtherDocument(() => { calls += 1; });
  await tick();
  assert.equal(calls, 1);
});

test('after an ambiguous report during the start, a slow page holds neither the start nor a false failure', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  const report = page.bindings.get('__minutesAudioDocument__');
  let answer;
  page.evaluate = async (expression) => {
    // The page answers "which document is current" only when the test says so.
    if (expression.includes('.id()')) return new Promise((resolve) => { answer = resolve; });
    if (!expression.includes('.start()')) return true;
    await report('2000-unknown');
    return '1000.5-recorder';
  };
  // begin() returns without waiting for the answer, so the session can move on (and its time limit starts).
  await capture.begin();
  let calls = 0;
  capture.onOtherDocument(() => { calls += 1; });
  await tick();
  assert.equal(calls, 0);
  // A late answer naming the recorder's document is no interruption; naming another one would be.
  answer('1000.5-recorder');
  await tick();
  assert.equal(calls, 0);

  const replaced = fakePage();
  const second = await install(replaced, await setup(t));
  const reportReplaced = replaced.bindings.get('__minutesAudioDocument__');
  replaced.evaluate = async (expression) => {
    if (expression.includes('.id()')) return new Promise((resolve) => setTimeout(() => resolve('2000-replacement'), 10));
    if (!expression.includes('.start()')) return true;
    await reportReplaced('2000-replacement');
    return '1000.5-recorder';
  };
  await second.begin();
  let replacedCalls = 0;
  second.onOtherDocument(() => { replacedCalls += 1; });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(replacedCalls, 1);
});

test('a stop answered by a document that never recorded fails, even before that document reported', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await begunCapture(page, outputPath);
  page.evaluate = async () => 'idle';
  await assert.rejects(capture.stop(), (error) => error.code === 'capture_failed' && /reloaded/.test(error.message));
  assert.equal(await readFile(outputPath, 'utf8'), 'audio');
});

test('a last write that is still under way at the stop and then fails is not a success', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const openStream = () => {
    const stream = new Writable({
      write: (_chunk, _encoding, done) => setTimeout(() => done(new Error('test-disk-full')), 10),
      // A file closes before its error is emitted, so `end` reports the error first.
      destroy: (error, done) => setTimeout(() => done(error), 20),
    });
    setImmediate(() => stream.emit('open'));
    return stream;
  };
  const capture = await install(page, outputPath, { openStream });
  await capture.begin();
  await page.bindings.get('__minutesAudioTrack__')();
  await page.bindings.get('__minutesAudioChunk__')(Buffer.from('audio').toString('base64'));
  await assert.rejects(capture.stop(), (error) => error.code === 'capture_failed' && /test-disk-full/.test(error.message));
});

test('one end screen found is enough while the platform\'s other end screens are still awaited', async (t) => {
  const { page, capture, failures, documentReports } = await watchedCapture(t);
  page.waitForSelector = (selector) => (selector === '.ended' ? Promise.resolve({}) : new Promise(() => {}));
  watchRecorderDocument(page, capture, ['.other', '.ended'], 10);
  await documentReports('2000-replacement');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(failures, []);
});

test('a meeting that ends before any slice arrived is a failure, not a recording', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  const capture = await install(page, outputPath);
  await capture.begin();
  await page.bindings.get('__minutesAudioTrack__')();
  // The end screen is a new document, which never recorded.
  page.evaluate = async () => 'idle';
  await assert.rejects(capture.stop({ meetingEnded: true }), (error) => error.code === 'capture_failed' && /No audio reached the file/.test(error.message));
});

test('a file that cannot be closed is not a success', async (t) => {
  const outputPath = await setup(t);
  const page = fakePage();
  // A real file whose close reports an error, as a network drive does when it could not store the last data.
  const openStream = (file) => fs.createWriteStream(file, {
    fs: { open: fs.open, write: fs.write, close: (fd, done) => fs.close(fd, () => done(new Error('test-close-failed'))) },
  });
  const capture = await install(page, outputPath, { openStream });
  await capture.begin();
  await page.bindings.get('__minutesAudioTrack__')();
  await page.bindings.get('__minutesAudioChunk__')(Buffer.from('audio').toString('base64'));
  await assert.rejects(capture.stop(), (error) => error.code === 'capture_failed' && /test-close-failed/.test(error.message));
  assert.equal(await readFile(outputPath, 'utf8'), 'audio');
});

for (const broken of ['AudioContext', 'MediaRecorder']) {
  test(`a new document reports itself even when its ${broken} cannot be created`, async () => {
    const reports = [];
    const refuse = class { constructor() { throw new Error('test-not-available'); } };
    const node = { connect() {}, start() {}, offset: {} };
    const window = {
      performance, setTimeout,
      EventTarget: class { addEventListener() {} removeEventListener() {} },
      RTCPeerConnection: class {},
      AudioContext: class { createMediaStreamDestination() { return {}; } createConstantSource() { return node; } },
      MediaRecorder: class { static isTypeSupported() { return true; } },
      __minutesAudioDocument__: async (id) => { reports.push(id); },
      [broken]: refuse,
    };
    if (broken === 'MediaRecorder') refuse.isTypeSupported = () => true;
    window.window = window;
    window.top = window;
    assert.throws(() => vm.runInNewContext(CAPTURE_INIT_SCRIPT, window), /test-not-available/);
    assert.equal(reports.length, 1);
    assert.match(reports[0], /^\d+(?:\.\d+)?-[0-9a-z]+$/);
  });
}
