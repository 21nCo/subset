// Browser access comes from the shared local page; Timer operations and the daemon's stream live here.
import { browserClient, linkNonce, sessionStorageFor } from '@subset.dev/local-access/browser-client';
import type { TimerBoardResult } from '@subset.dev/timer-core';
import type { TimerActionOutcome, TimerBoardActions } from '@subset.dev/timer-core/view-model';

const { key, keep } = sessionStorageFor('subset-timer.session');
const apiHeaders = () => ({ 'X-Subset-Request': '1', 'X-Subset-Session': key() });

async function accessRequest<T>(path: string, method = 'GET', body?: object, more?: Record<string, string>, allow: number[] = [], signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, {
    method, cache: 'no-store', redirect: 'error', signal,
    headers: { ...apiHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}), ...more },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw Object.assign(new Error('Subset Timer doesn’t answer.'), { code: 'stopped' }); });
  const data = await response.json().catch(() => null);
  if (!data || (!response.ok && !allow.includes(response.status))) {
    throw new Error(errorMessage(data) ?? 'The Timer board could not open this browser.');
  }
  return data as T;
}

export const browser = browserClient(accessRequest, keep, (id) => {
  if (!/^[\w-]{1,64}$/.test(id)) throw new Error('Invalid browser.');
  return id;
});

/** The first wait before reopening a stream that failed; it doubles after each failure, up to the maximum. */
export const RETRY_MIN_MS = 1_000;
export const RETRY_MAX_MS = 15_000;
/** The daemon sends a heartbeat every 15 s; a stream silent for three of them is reopened. */
export const STALE_MS = 45_000;
const FIRST_STATE_MS = 5_000;

/** `no-session`: the server is there but does not know this page, which must be opened again from its URL. */
export type Connection = 'connecting' | 'live' | 'unavailable' | 'no-session' | 'stalled';

function errorMessage(body: unknown): string | null {
  const error = body && typeof body === 'object' ? (body as { error?: { message?: unknown } }).error : undefined;
  return typeof error?.message === 'string' ? error.message : null;
}

const notAnswering = 'Timer is not answering.';

export const actions: TimerBoardActions = {
  async invoke(operation, input) {
    const response = await fetch(`/api/ops/${encodeURIComponent(operation)}`, {
      method: 'POST',
      headers: { ...apiHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify(input)
    }).catch(() => { throw new Error(notAnswering); });
    const body: unknown = await response.json().catch(() => null);
    // A 503 means the daemon did not run the operation (unreachable or shutting down), and a 401 that the
    // server refused this page. Throwing tells the board the change may never have reached the daemon, so
    // it does not read the board after it.
    if (response.status === 503 || response.status === 401 || !body || typeof body !== 'object') {
      const message = errorMessage(body);
      throw new Error(message && !/\bdaemon\b/i.test(message) ? message : notAnswering);
    }
    return body as TimerActionOutcome;
  }
};

/** One `event:`/`data:` block of the stream, with `data` parsed as JSON; null when it is not one. */
function parseFrame(block: string): { event: string; data: unknown } | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) event = line.slice(7);
    else if (line.startsWith('data: ')) data.push(line.slice(6));
  }
  if (!data.length) return null;
  try {
    return { event, data: JSON.parse(data.join('\n')) };
  } catch {
    return null;
  }
}

/**
 * Follows the daemon's state: calls `onState` with each `state` event's `structuredContent` and
 * `onConnection` as the stream opens and fails. A failed, refused, ended or silent stream is reopened after
 * a wait that grows from 1 s to 15 s and starts again at 1 s once a state arrives, so a page without a
 * session recovers when another tab of this browser gets one. A page that has never received state gets one retry
 * for a stream that times out before delivering state.
 * Returns a stop function.
 */
export function followState({ onState, onConnection }: { onState(result: TimerBoardResult): void; onConnection(connection: Connection): void }): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let retryHandle: ReturnType<typeof setTimeout> | undefined;
  let delay = RETRY_MIN_MS;
  let retriedStart = false;
  let receivedState = false;

  async function open() {
    const current = new AbortController();
    controller = current;
    let failure: Connection = 'unavailable';
    let staleHandle: ReturnType<typeof setTimeout> | undefined;
    let firstStateHandle: ReturnType<typeof setTimeout> | undefined;
    let waitingForState = false;
    const touch = () => {
      clearTimeout(staleHandle);
      staleHandle = setTimeout(() => current.abort(), STALE_MS);
    };
    // Once for the answer to the link, from when it is sent, and once for the first state, from when the stream is asked for.
    const limit = () => {
      clearTimeout(firstStateHandle);
      firstStateHandle = setTimeout(() => {
        waitingForState = true;
        current.abort();
      }, FIRST_STATE_MS);
    };
    try {
      await browser.startSession(current.signal, limit);
      current.signal.throwIfAborted();
      if (stopped) return;
      limit();
      const response = await fetch('/api/events', { headers: apiHeaders(), cache: 'no-store', signal: current.signal });
      if (response.status === 401) failure = 'no-session';
      if (!response.ok || !response.body) {
        waitingForState = false;
        throw new Error(`HTTP ${response.status}`);
      }
      waitingForState = true;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done || current.signal.aborted) break;
        touch();
        buffer += value;
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const frame = parseFrame(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
          if (frame?.event !== 'state') continue;
          clearTimeout(firstStateHandle);
          waitingForState = false;
          receivedState = true;
          delay = RETRY_MIN_MS;
          onConnection('live');
          onState((frame.data as { structuredContent: TimerBoardResult }).structuredContent);
        }
      }
    } catch {
      // A refused, failed or aborted stream is retried below.
    } finally {
      clearTimeout(staleHandle);
      clearTimeout(firstStateHandle);
    }
    if (stopped) return;
    if (waitingForState && !receivedState) {
      if (retriedStart) {
        onConnection('stalled');
        return;
      }
      retriedStart = true;
      retryHandle = setTimeout(open, RETRY_MIN_MS);
      return;
    }
    retriedStart = false;
    onConnection(failure);
    retryHandle = setTimeout(open, delay);
    delay = Math.min(delay * 2, RETRY_MAX_MS);
  }

  // A board URL pasted into this tab changes only the fragment, which does not load the page again.
  const onHashChange = () => {
    if (linkNonce()) location.reload();
  };
  addEventListener('hashchange', onHashChange);

  void open();
  return () => {
    stopped = true;
    removeEventListener('hashchange', onHashChange);
    clearTimeout(retryHandle);
    controller?.abort();
  };
}
