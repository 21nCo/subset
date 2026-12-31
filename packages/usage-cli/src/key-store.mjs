// The system's own key store (Keychain, Credential Manager, Secret Service), through SecFn.
const reasons = new Set(['unavailable', 'locked', 'refused', 'failed']);
/** Why a call to the store did not work: 'unavailable' | 'locked' | 'refused' | 'failed'. */
export const reasonOf = (error) => reasons.has(error?.reason) ? error.reason : 'failed';

/** Carries the reason only. The library's own error could repeat what it was given. */
export class KeyStoreError extends Error {
  constructor(reason) {
    super(`The key store did not answer (${reason}).`);
    this.name = 'KeyStoreError';
    this.reason = reason;
  }
}

/**
 * A store that does not ask the person again for a key it refused, until `forget()`. A page that refreshes by itself
 * must not bring the system's question back each time. macOS says 'failed' for a wrong password, a locked keychain
 * and a forbidden entry alike.
 */
export function askOnce(store, platform = process.platform) {
  const refused = new Map();
  return {
    ...store,
    forget: () => refused.clear(),
    async get(name) {
      if (refused.has(name)) throw new KeyStoreError(refused.get(name));
      try { return await store.get(name); }
      catch (error) {
        const reason = reasonOf(error);
        if (reason === 'refused' || (reason === 'failed' && platform === 'darwin')) refused.set(name, reason);
        throw error;
      }
    },
  };
}

/**
 * Nothing is loaded before the first call. The library limits each call to `timeoutMs`; the limit here is a
 * little longer and also ends the wait for a library that never answers.
 */
export function createKeyStore({ service = 'Subset Usage', load = () => import('@secfn/keychain'), timeoutMs = 60_000 } = {}) {
  let opened;
  function open() {
    if (opened) return opened;
    const opening = (async () => {
      let library;
      try { library = await load(); } catch { throw new KeyStoreError('unavailable'); }
      if (typeof library?.openKeyStore !== 'function') throw new KeyStoreError('unavailable');
      return library.openKeyStore({ service, timeoutMs });
    })();
    opened = opening;
    opening.catch(() => { if (opened === opening) opened = undefined; });
    return opening;
  }

  // One call at a time, so the limit counts from when a call begins and not from when it had to wait.
  let tail = Promise.resolve();
  function call(run) {
    const next = tail.then(async () => {
      let timer;
      let expired = false;
      const limit = timeoutMs + Math.min(timeoutMs, 5_000);
      const deadline = performance.now() + limit;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => { expired = true; reject(new KeyStoreError('failed')); }, limit);
      });
      const ready = open().then((store) => {
        if (expired || performance.now() >= deadline) throw new KeyStoreError('failed');
        return run(store);
      });
      try { return await Promise.race([ready, late]); }
      catch (error) { throw new KeyStoreError(reasonOf(error)); }
      finally { clearTimeout(timer); }
    });
    tail = next.catch(() => {});
    return next;
  }

  return {
    /** @returns {Promise<{ ok: true } | { ok: false, reason: 'unavailable' | 'locked' }>} */
    async available() {
      try {
        const state = await call((store) => store.available());
        return state?.ok === true ? { ok: true } : { ok: false, reason: state?.reason === 'locked' ? 'locked' : 'unavailable' };
      } catch (error) { return { ok: false, reason: error.reason === 'locked' ? 'locked' : 'unavailable' }; }
    },
    /** @returns {Promise<string | null>} null when there is no such key */
    get: (name) => call(async (store) => {
      const key = await store.get(name);
      if (key !== null && typeof key !== 'string') throw new KeyStoreError('failed');
      return key;
    }),
    /** `still` is called when the turn of this call has come, and stops it by throwing. */
    set: (name, key, still) => call(async (store) => { still?.(); await store.set(name, key); }),
    /** @returns {Promise<boolean>} false when there was no such key */
    remove: (name, still) => call(async (store) => { still?.(); return await store.remove(name) === true; }),
  };
}
