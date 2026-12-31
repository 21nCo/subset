import { createWriteStream, type WriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { FileNotClosedError, MinutesError } from '../driver.js';

const CHUNK_BINDING = '__minutesAudioChunk__';
const TRACK_BINDING = '__minutesAudioTrack__';
const DOCUMENT_BINDING = '__minutesAudioDocument__';

/**
 * Injected before the meeting page's own scripts. It hooks `RTCPeerConnection` track events, mixes
 * every remote audio track into one `MediaStreamDestination`, and records it with `MediaRecorder`
 * (WebM/Opus when available) in 4-second slices sent to Node as base64.
 *
 * A silent source keeps the timeline continuous. Only the top-level document records, so a page with several frames still produces one WebM stream.
 * `window.__minutesCapture__.stop()` stops the recorder and resolves after the final slice reached Node:
 * true when every slice was delivered, false when one was lost, 'idle' when this document never recorded. Each connected remote track is reported to
 * Node, so a recording that only ever held the silent source is detected even if the page has closed.
 */
export const CAPTURE_INIT_SCRIPT = `
(function () {
  if (window.top !== window || window.__minutesCapture__) return;
  // Identifies this document. Each new top-level document runs this script again and reports its own id; a
  // history-API URL change keeps the document and reports nothing. The time origin only makes ids unique; Node never
  // orders documents by it, since the clock can move.
  const documentId = String(performance.timeOrigin) + '-' + Math.random().toString(36).slice(2);
  // Report the document to Node. The binding can arrive a moment after this script runs, so retry briefly.
  // This comes before the recorder's setup: a document whose setup fails has replaced the recorder's all the same.
  (function report(attempt) {
    if (window.${DOCUMENT_BINDING}) { window.${DOCUMENT_BINDING}(documentId).catch(function () {}); return; }
    if (attempt < 50) setTimeout(function () { report(attempt + 1); }, 20);
  })(0);
  const ctx = new AudioContext({ sampleRate: 48000 });
  const destination = ctx.createMediaStreamDestination();
  // One source per remote audio track (a stream can carry several), deduplicated by track id.
  const seen = new Set();
  // A silent source keeps the recording's timeline running from the start, so the file is valid
  // and aligned to meeting time even before (or without) any remote audio.
  const silence = ctx.createConstantSource();
  silence.offset.value = 0;
  silence.connect(destination);
  silence.start();

  function connect(track) {
    if (seen.has(track.id)) return;
    seen.add(track.id);
    try {
      ctx.createMediaStreamSource(new MediaStream([track])).connect(destination);
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      if (window.${TRACK_BINDING}) window.${TRACK_BINDING}().catch(function () {});
    } catch (error) {
      console.warn('[minutes] could not connect an audio stream', error);
    }
  }

  // One wrapper per listener, so adding the same listener twice is still deduplicated by the browser and
  // removeEventListener with the page's original listener still removes it.
  const wrappers = new WeakMap();
  const isTrackListener = function (target, type, listener) {
    return type === 'track' && target instanceof RTCPeerConnection && listener && (typeof listener === 'function' || typeof listener === 'object');
  };
  const originalAdd = EventTarget.prototype.addEventListener;
  const originalRemove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (isTrackListener(this, type, listener)) {
      let wrapped = wrappers.get(listener);
      if (!wrapped) {
        wrapped = function (event) {
          if (event.track && event.track.kind === 'audio') connect(event.track);
          return typeof listener === 'function' ? listener.apply(this, arguments) : listener.handleEvent(event);
        };
        wrappers.set(listener, wrapped);
      }
      return originalAdd.call(this, type, wrapped, options);
    }
    return originalAdd.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    if (isTrackListener(this, type, listener) && wrappers.has(listener)) {
      return originalRemove.call(this, type, wrappers.get(listener), options);
    }
    return originalRemove.call(this, type, listener, options);
  };

  const ontrack = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'ontrack');
  if (ontrack && ontrack.set) {
    Object.defineProperty(RTCPeerConnection.prototype, 'ontrack', {
      configurable: true,
      get: function () { return ontrack.get ? ontrack.get.call(this) : undefined; },
      set: function (handler) {
        const wrapped = function (event) {
          if (event.track && event.track.kind === 'audio') connect(event.track);
          return handler && handler.apply(this, arguments);
        };
        ontrack.set.call(this, handler ? wrapped : handler);
      },
    });
  }

  function toBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  const mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find(function (type) { return MediaRecorder.isTypeSupported(type); }) || '';
  const recorder = new MediaRecorder(destination.stream, mimeType ? { mimeType: mimeType } : {});
  let pending = Promise.resolve();
  let lostSlice = false;
  let started = false;
  recorder.ondataavailable = function (event) {
    if (!event.data || event.data.size === 0) return;
    const blob = event.data;
    pending = pending
      .then(function () { return blob.arrayBuffer(); })
      .then(function (buffer) { return window.${CHUNK_BINDING}(toBase64(buffer)); })
      .catch(function (error) {
        lostSlice = true;
        console.warn('[minutes] an audio slice was not delivered', error);
      });
  };
  window.__minutesCapture__ = {
    // Called by Node once the bot is in the meeting, so pages loaded during the join flow never
    // start a recorder of their own and the file holds exactly one WebM stream.
    // Returns this document's id, so Node knows which document holds the recorder.
    start: function () {
      if (recorder.state === 'inactive') recorder.start(4000);
      started = true;
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      return documentId;
    },
    // This document's id, so Node can ask which document is current.
    id: function () { return documentId; },
    stop: function () {
      return new Promise(function (resolve) {
        // A document that never recorded has nothing to confirm; Node must not take it for the recorder's answer.
        if (!started) { resolve('idle'); return; }
        const done = function () { pending.then(function () { resolve(!lostSlice); }); };
        if (recorder.state === 'inactive') { done(); return; }
        recorder.addEventListener('stop', done, { once: true });
        recorder.stop();
      });
    },
  };
})();
`;

export interface AudioCapture {
  /** Starts the recorder in the current document (the meeting page). Call after the join. */
  begin(): Promise<void>;
  /**
   * Resolves with a `capture_failed` error as soon as the recording is known to be broken: the first failed
   * write to the file, or a call to `fail`. It never rejects and stays pending while the recording is healthy,
   * so the session can end at once instead of recording nothing until the meeting ends.
   */
  readonly failed: Promise<MinutesError>;
  /** Marks the recording broken, for example when the meeting page loads a new document after the join. */
  fail(message: string): void;
  /**
   * Calls `listener` when another main-frame document replaces the one holding the recorder (a reload or a
   * cross-document navigation of the meeting page); if that already happened, `listener` is called at once.
   * Returns a function that removes the listener.
   */
  onOtherDocument(listener: () => void): () => void;
  /**
   * Stops recording, waits for the last slice, closes the file, and returns its size in bytes. Throws
   * `capture_failed` (after closing the file) when a write failed, the recording was marked broken, audio
   * slices were not delivered, no slice arrived at all, or no remote audio track ever reached the recorder (the file
   * would hold only silence).
   * It also throws when another document replaced the recorder's, unless `meetingEnded` says the platform's end
   * screen was seen: a stop soon after a reload must not pass for a complete recording.
   */
  stop(options?: { meetingEnded?: boolean }): Promise<number>;
}

const RELOADED_MESSAGE = 'The meeting page reloaded after the bot joined, so the recording stopped there.';

/** How long a document loaded after the join has to show a "meeting ended" screen before it counts as a broken recording. */
export const END_SCREEN_GRACE_MS = 5_000;

/**
 * Call once the recorder has started (after `begin`). The recorder lives in the document it started in, and a new
 * document cannot append a second WebM stream to the file, so the recording is broken once another top-level
 * document reports in (`AudioCapture.onOtherDocument`; a history-API URL change keeps the document and reports
 * nothing). `capture.fail` is then called unless one of `endSelectors` (the platform's "meeting ended" screen, which
 * the session reports as the end) shows within `graceMs` of that report. Returns a function that stops watching; a
 * judgement still pending when it is called reports nothing.
 */
export function watchRecorderDocument(
  page: Pick<Page, 'waitForSelector'>,
  capture: Pick<AudioCapture, 'fail' | 'onOtherDocument'>,
  endSelectors: readonly string[],
  graceMs = END_SCREEN_GRACE_MS,
): () => void {
  let cancelled = false;
  const grace = Math.max(1, graceMs);
  const unsubscribe = capture.onOtherDocument(() => {
    // One new document is enough to judge: the recorder cannot come back.
    unsubscribe();
    void (async () => {
      // The first end screen found decides; the others keep waiting until the grace period ends.
      const endScreen = Promise.any(endSelectors.map((selector) => page.waitForSelector(selector, { timeout: grace })));
      const shown = await Promise.race([endScreen.then(() => true, () => false), delay(grace).then(() => false)]);
      if (cancelled || shown) return;
      capture.fail(RELOADED_MESSAGE);
    })();
  });
  return () => { cancelled = true; unsubscribe(); };
}

/** Says in plain words why the file could not be written. */
function writeFailureMessage(error: NodeJS.ErrnoException): string {
  return error.code === 'ENOSPC'
    ? 'The disk is full, so the recording stopped there.'
    : `The recording could not be written to disk, so it stopped there: ${error.message}`;
}

/** Whether `id` has the shape of a document id from CAPTURE_INIT_SCRIPT. */
function isDocumentId(id: string): boolean {
  return /^\d+(?:\.\d+)?-[0-9a-z]+$/.test(id);
}

/** Resolves after `ms`, without keeping the process alive. */
const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

export interface CaptureOptions {
  /** Opens the output file. Tests pass a stream that fails; the default creates `outputPath` with mode 0600. */
  openStream?: (outputPath: string) => WriteStream;
  /** How long `stop` waits for the file to close, so a drive that hangs cannot hold the session. Defaults to 10 seconds. */
  closeTimeoutMs?: number;
}

/** Installs the capture script and the chunk binding on `page`. Call before navigating. */
export async function installAudioCapture(page: Page, outputPath: string, options: CaptureOptions = {}): Promise<AudioCapture> {
  let stream: WriteStream;
  try {
    // The session reserved this (empty) file; take it over.
    stream = options.openStream ? options.openStream(outputPath) : createWriteStream(outputPath, { flags: 'w', mode: 0o600 });
    await new Promise<void>((resolve, reject) => {
      stream.once('open', () => resolve());
      stream.once('error', reject);
    });
  } catch (error) {
    throw new MinutesError('output_unwritable', `Cannot create ${outputPath}: ${(error as Error).message}`);
  }

  let bytes = 0;
  let writeError: Error | null = null;
  // The first reason the recording broke; later ones add nothing.
  let failure: MinutesError | null = null;
  let reportFailure: (error: MinutesError) => void = () => {};
  const failed = new Promise<MinutesError>((resolve) => { reportFailure = resolve; });
  const fail = (message: string) => {
    if (failure) return;
    failure = new MinutesError('capture_failed', message);
    reportFailure(failure);
  };
  // Errors of opening and closing the file; a failed write is also reported by the write itself (see below).
  stream.on('error', (error) => {
    writeError ??= error;
    fail(writeFailureMessage(error));
  });

  let lateSlices = 0;
  let remoteTracks = 0;
  // The document whose recorder `begin` started. Documents that reported before begin() (the join flow's) and the
  // recorder's own are never replacements. Each document reports once, at creation, so after the start any other
  // id is a new document. Reports that arrive while start() is answering are ambiguous (a late join-flow report,
  // or a replacement); begin() then asks the page which document is current. No clock is involved.
  let recorder: string | null = null;
  let starting = false;
  const seenBeforeStart = new Set<string>();
  const reportsWhileStarting: string[] = [];
  // Another document is reported once and remembered, so a listener that subscribes later still hears of it.
  let otherDocumentSeen = false;
  const documentListeners = new Set<() => void>();
  const reportOtherDocument = () => {
    if (otherDocumentSeen) return;
    otherDocumentSeen = true;
    for (const listener of [...documentListeners]) listener();
  };
  try {
    await page.exposeFunction(CHUNK_BINDING, (base64: unknown) => {
      if (typeof base64 !== 'string') return;
      if (stream.writableEnded) { lateSlices += 1; return; }
      // After a failed write the file is incomplete; stop buffering slices that cannot be saved.
      if (writeError) return;
      const chunk = Buffer.from(base64, 'base64');
      bytes += chunk.length;
      // The write's own answer comes before the file is closed, and closing can hang on a drive that is gone.
      stream.write(chunk, (error) => {
        if (!error) return;
        writeError ??= error;
        fail(writeFailureMessage(error));
      });
    });
    await page.exposeFunction(TRACK_BINDING, () => { remoteTracks += 1; });
    // A binding, not a function, so the calling frame is known: only the main frame's documents count, never an
    // embedded frame that calls the function itself.
    await page.exposeBinding(DOCUMENT_BINDING, (source, id: unknown) => {
      if (source.frame !== page.mainFrame() || typeof id !== 'string') return;
      if (!isDocumentId(id)) return;
      if (recorder !== null) {
        // After the start, any document not seen before is a new one, by arrival.
        if (id !== recorder && !seenBeforeStart.has(id)) reportOtherDocument();
        return;
      }
      if (starting) { if (reportsWhileStarting.length < 256) reportsWhileStarting.push(id); }
      else if (seenBeforeStart.size < 256) seenBeforeStart.add(id);
    });
    await page.addInitScript(CAPTURE_INIT_SCRIPT);
  } catch (error) {
    // Leave no empty file and no open stream behind.
    await new Promise<void>((resolve) => stream.end(() => resolve()));
    await rm(outputPath, { force: true }).catch(() => {});
    throw new MinutesError('capture_failed', `Could not install audio capture: ${(error as Error).message}`);
  }

  let stopped: Promise<number> | null = null;
  let begun = false;
  return {
    failed,
    fail,
    onOtherDocument(listener) {
      if (otherDocumentSeen) {
        queueMicrotask(listener);
        return () => {};
      }
      documentListeners.add(listener);
      return () => { documentListeners.delete(listener); };
    },
    async begin() {
      starting = true;
      let started: unknown;
      try {
        started = await page.evaluate('window.__minutesCapture__ ? window.__minutesCapture__.start() : false');
      } finally {
        starting = false;
      }
      if (typeof started !== 'string' || !isDocumentId(started)) throw new MinutesError('capture_failed', 'Audio capture is not available on the meeting page.');
      recorder = started;
      begun = true;
      const ambiguous = reportsWhileStarting.filter((id) => id !== started);
      for (const id of ambiguous) seenBeforeStart.add(id);
      if (ambiguous.length > 0) {
        // Another document reported while start() was answering: a replacement if it is now the current document,
        // a late join-flow report if the recorder's document still is. The answer is awaited in the background, so
        // a slow or hung page neither holds the session in `joining` (its time limit starts) nor is mistaken for a
        // replacement before it answers; a page that fails to answer (mid-navigation) counts as replaced.
        void page.evaluate('window.__minutesCapture__ ? window.__minutesCapture__.id() : null')
          .catch(() => null)
          .then((current) => { if (current !== started) reportOtherDocument(); });
      }
    },
    stop({ meetingEnded = false } = {}) {
      stopped ??= (async () => {
        // Nothing to flush when recording never began. Once it began, only the recorder's own confirmation
        // counts: a page that closed took its last, undelivered slice with it.
        let flushed = true;
        if (begun) {
          const result = page.isClosed() ? 'closed' : await Promise.race([
            page.evaluate('window.__minutesCapture__ ? window.__minutesCapture__.stop() : false').catch(() => 'error'),
            new Promise((resolve) => setTimeout(() => resolve('timeout'), 10_000).unref()),
          ]);
          const replaced = otherDocumentSeen || result === 'idle';
          if (replaced && !meetingEnded) fail(RELOADED_MESSAGE);
          flushed = result === true || (result === 'idle' && meetingEnded);
        }
        // Wait until the file is closed: a last write or the close itself can still fail, and the stream's 'error'
        // event (see above) comes before its 'close' event.
        const closed = await new Promise<boolean>((resolve) => {
          if (stream.closed) { resolve(true); return; }
          const timer = setTimeout(() => resolve(false), options.closeTimeoutMs ?? 10_000);
          stream.once('close', () => { clearTimeout(timer); resolve(true); });
          stream.end();
        });
        if (!closed) throw new FileNotClosedError('capture_failed', writeError ? writeFailureMessage(writeError) : 'The file could not be closed in time.');
        if (writeError) throw new MinutesError('capture_failed', writeFailureMessage(writeError));
        if (failure) throw failure;
        if (!flushed || lateSlices > 0) {
          throw new MinutesError('capture_failed', 'The recorder did not hand over all of its audio, so the end of the recording may be missing.');
        }
        if (begun && remoteTracks === 0) {
          throw new MinutesError('capture_failed', 'No participant audio reached the recorder, so the recording holds only silence.');
        }
        // The meeting can end, or its end screen replace the page, before the first slice arrived.
        if (begun && bytes === 0) throw new MinutesError('capture_failed', 'No audio reached the file, so there is no recording.');
        return bytes;
      })();
      return stopped;
    },
  };
}
