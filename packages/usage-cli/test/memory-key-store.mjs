// SecFn's key store interface over a Map, for tests. No test touches the system's key store.
class MemoryStoreError extends Error {
  constructor(reason, detail) { super(`memory store: ${reason} ${detail}`); this.reason = reason; }
}

/**
 * `fail(operation, name)` gives a reason to fail with, or undefined. A promise that never settles is a call that hangs.
 * @param {{ entries?: Map<string, string>, fail?: (operation: string, name?: string) => any }} [options]
 */
export function createMemoryKeyStore({ entries = new Map(), fail = () => undefined } = {}) {
  const calls = [];
  async function begin(operation, name, detail = '') {
    calls.push(name === undefined ? [operation] : [operation, name]);
    const reason = await fail(operation, name);
    // A library may repeat what it was given. Nothing of this message may be seen outside the adapter.
    if (reason) throw new MemoryStoreError(reason, detail);
  }
  return {
    entries, calls,
    async available() {
      calls.push(['available']);
      const reason = await fail('available');
      return reason ? { ok: false, reason } : { ok: true };
    },
    async get(name) { await begin('get', name); return entries.get(name) ?? null; },
    async set(name, secret) { await begin('set', name, secret); entries.set(name, secret); },
    async remove(name) { await begin('remove', name); return entries.delete(name); },
    async names() { throw new Error('names() must not be called.'); },
  };
}
