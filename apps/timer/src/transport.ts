// The page's transport to `subset-timer serve`: each operation is POST /api/ops/<name>, and the daemon's
// state arrives as a server-sent event stream from /api/events. Every request carries the header
// X-Subset-Timer: 1, which the server requires on /api/*. EventSource cannot send a header, so the
// stream is read with fetch.
//
// The server also requires its session cookie. The board's URL holds the server's token in its fragment
// (`#token=…`); the page posts it to /api/session for the cookie and drops it from the address bar. The
// answer's X-Subset-Session header is a key the page sends back with each request, because a browser sends
// the cookie to other servers on this computer too. The page keeps it in its origin's storage.
import type { TimerBoardResult } from '@subset.dev/timer-core';
import type { TimerActionOutcome, TimerBoardActions } from '@subset.dev/timer-core/view-model';

const SESSION_KEY = 'subset-timer.session';
/** The key when the browser keeps no storage; it then lasts until the page is reloaded. */
let unstoredKey = '';

function keepKey(key: string): void {
  unstoredKey = key;
  try {
    localStorage.setItem(SESSION_KEY, key);
  } catch {
    // Storage is off or full.
  }
}

/** The headers of every request. The stored key is read each time, as another tab may have a newer one. */
function apiHeaders(): Record<string, string> {
  let key: string | null = null;
  try {
    key = localStorage.getItem(SESSION_KEY);
  } catch {
    // Storage is off.
  }
  return { 'X-Subset-Timer': '1', 'X-Subset-Session': key ?? unstoredKey };
}

/** The first wait before reopening a stream that failed; it doubles after each failure, up to the maximum. */
export const RETRY_MIN_MS = 1_000;
export const RETRY_MAX_MS = 15_000;
/** The daemon sends a heartbeat every 15 s; a stream silent for three of them is reopened. */
export const STALE_MS = 45_000;

/** `no-session`: the server is there but does not know this page, which must be opened again from its URL. */
export type Connection = 'connecting' | 'live' | 'unavailable' | 'no-session';

const urlToken = () => /^#token=(.+)$/.exec(location.hash)?.[1];

/**
 * Trades the token in the page's URL, if there is one, for the session cookie. A token the server refuses
 * is dropped too: the page may still hold a session, and the event stream tells.
 */
async function takeSession(signal: AbortSignal): Promise<void> {
  const token = urlToken();
  if (!token) return;
  const response = await fetch('/api/session', {
    method: 'POST',
    headers: { ...apiHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
    signal
  });
  if (!response.ok && response.status !== 401) throw new Error(`HTTP ${response.status}`);
  const key = response.headers.get('x-subset-session');
  if (key) keepKey(key);
  history.replaceState(null, '', location.pathname + location.search);
}

function errorMessage(body: unknown): string | null {
  const error = body && typeof body === 'object' ? (body as { error?: { message?: unknown } }).error : undefined;
  return typeof error?.message === 'string' ? error.message : null;
}

export const actions: TimerBoardActions = {
  async invoke(operation, input) {
    const response = await fetch(`/api/ops/${encodeURIComponent(operation)}`, {
      method: 'POST',
      headers: { ...apiHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify(input)
    });
    const body: unknown = await response.json().catch(() => null);
    // A 503 means the daemon did not run the operation (unreachable or shutting down), and a 401 that the
    // server refused this page. Throwing tells the board the change may never have reached the daemon, so
    // it does not read the board after it.
    if (response.status === 503 || response.status === 401 || !body || typeof body !== 'object') {
      throw new Error(errorMessage(body) ?? `The Timer daemon is unavailable (HTTP ${response.status}).`);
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
 * session recovers when another tab of this browser gets one. Returns a stop function.
 */
export function followState({ onState, onConnection }: { onState(result: TimerBoardResult): void; onConnection(connection: Connection): void }): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let retryHandle: ReturnType<typeof setTimeout> | undefined;
  let delay = RETRY_MIN_MS;

  async function open() {
    const current = new AbortController();
    controller = current;
    let failure: Connection = 'unavailable';
    let staleHandle: ReturnType<typeof setTimeout> | undefined;
    const touch = () => {
      clearTimeout(staleHandle);
      staleHandle = setTimeout(() => current.abort(), STALE_MS);
    };
    try {
      touch();
      await takeSession(current.signal);
      const response = await fetch('/api/events', { headers: apiHeaders(), cache: 'no-store', signal: current.signal });
      if (response.status === 401) failure = 'no-session';
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        touch();
        buffer += value;
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const frame = parseFrame(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
          if (frame?.event !== 'state') continue;
          delay = RETRY_MIN_MS;
          onConnection('live');
          onState((frame.data as { structuredContent: TimerBoardResult }).structuredContent);
        }
      }
    } catch {
      // A refused, failed or aborted stream is retried below.
    } finally {
      clearTimeout(staleHandle);
    }
    if (stopped) return;
    onConnection(failure);
    retryHandle = setTimeout(open, delay);
    delay = Math.min(delay * 2, RETRY_MAX_MS);
  }

  // A board URL pasted into this tab changes only the fragment, which does not load the page again.
  const onHashChange = () => {
    if (urlToken()) location.reload();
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
