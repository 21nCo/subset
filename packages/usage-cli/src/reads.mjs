// Shared, rate-limited account reads. Live reads of usage endpoints are rate-limited by their
// providers, start a subprocess, or can show a keychain prompt, so a result is reused for a while.

// How long a failed read is reused, so a denied keychain prompt is not shown again on the next read.
const FAILURE_MS = 60_000;
// After a 429 without Retry-After.
const COOLDOWN_MS = 5 * 60_000;

/**
 * Returns `throttled(key, minIntervalMs, read)`. A good result is reused for `minIntervalMs` and a
 * failure for at most a minute. After a 429 the last good values (with their original observation time)
 * stay until the provider's Retry-After, or five minutes, has passed.
 */
export function createThrottle({ now: clock = Date.now } = {}) {
  const cache = new Map();
  // Reads already in flight are shared, so concurrent refreshes call each provider once.
  const inFlight = new Map();
  async function throttled(key, minIntervalMs, read) {
    const now = clock();
    const entry = cache.get(key);
    if (entry?.account && now - entry.at < minIntervalMs) return entry.account;
    if (entry?.cooldownUntil > now) return entry.account ?? entry.error;
    // The shared promise includes the cache and rate-limit handling, so every concurrent caller gets the same answer.
    if (inFlight.has(key)) return inFlight.get(key);
    const pending = (async () => {
      const result = await read();
      // A read that `forget` dropped answers its own callers only.
      const store = (value) => { if (inFlight.get(key) === pending) cache.set(key, value); };
      if (result.errors?.some((error) => /rate_limited$/.test(error.code))) {
        store({ ...entry, error: result, cooldownUntil: clock() + (result.retryAfterMs ?? COOLDOWN_MS) });
        return entry?.account ?? result;
      }
      if (result.observedAt && ['ok', 'partial', 'blocked'].includes(result.state)) store({ account: result, at: now });
      else store({ error: result, cooldownUntil: clock() + Math.min(FAILURE_MS, minIntervalMs) });
      return result;
    })().finally(() => { if (inFlight.get(key) === pending) inFlight.delete(key); });
    inFlight.set(key, pending);
    return pending;
  }
  /** Drops a key, and any read of it still running, after something changed what it reads. */
  throttled.forget = (key) => { cache.delete(key); inFlight.delete(key); };
  return throttled;
}

/**
 * The read's result, or `late()` once `ms` has passed. The read itself goes on, and a throttled one is
 * still shared and kept, so the next refresh shows what it found.
 */
export function withDeadline(read, ms, late) {
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(late()), ms); });
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer));
}
