// NODE_OPTIONS preload: the system's window and the key store library are stand-ins, so no test shows a window or
// touches the key store of this computer. STAND_IN names a folder: `confirm` holds the answer, `keys.json` the keys,
// `locked` makes the store refuse, and `hold-available` or `hold-set` makes that call wait and write `held`. FAKE_FETCH names a module whose `answer(url, headers)` stands for the providers.
import { register } from 'node:module';

const confirm = `import { existsSync, readFileSync, appendFileSync } from 'node:fs';
const at = process.env.STAND_IN;
export async function confirmBrowser({ name, number, signal }) {
  appendFileSync(at + '/asked', JSON.stringify({ name, number }) + '\\n');
  while (!signal.aborted) {
    const answer = existsSync(at + '/confirm') ? readFileSync(at + '/confirm', 'utf8') : ''; // Empty while a test still writes it.
    if (answer) return answer;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return 'no';
}`;
const keychain = `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const at = process.env.STAND_IN;
export class KeyStoreError extends Error { constructor(reason) { super('The key store failed.'); this.reason = reason; } }
export async function openKeyStore() {
  const file = at + '/keys.json';
  const check = () => { if (existsSync(at + '/locked')) throw new KeyStoreError('locked'); };
  const hold = async (call) => { while (existsSync(at + '/hold-' + call)) { writeFileSync(at + '/held', call); await new Promise((resolve) => setTimeout(resolve, 20)); } };
  const read = () => { check(); return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; };
  return {
    available: async () => { await hold('available'); return existsSync(at + '/locked') ? { ok: false, reason: 'locked' } : { ok: true }; },
    get: async (name) => {
      const failure = at + '/read-error';
      if (existsSync(failure)) throw new KeyStoreError(readFileSync(failure, 'utf8'));
      return read()[name] ?? null;
    },
    set: async (name, value) => { await hold('set'); writeFileSync(file, JSON.stringify({ ...read(), [name]: value })); },
    remove: async (name) => { const all = read(); const had = name in all; delete all[name]; writeFileSync(file, JSON.stringify(all)); return had; },
    names: async () => Object.keys(read()),
  };
}`;
const source = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
register(source(`const replaced = { '@subset.dev/local-access/confirm': ${JSON.stringify(source(confirm))}, '@secfn/keychain': ${JSON.stringify(source(keychain))} };
export async function resolve(specifier, context, next) {
  return Object.hasOwn(replaced, specifier) ? { url: replaced[specifier], shortCircuit: true } : next(specifier, context);
}`));
if (process.env.FAKE_FETCH) {
  const { answer } = await import(process.env.FAKE_FETCH);
  globalThis.fetch = async (url, { headers = {} } = {}) => { const { status = 200, body } = await answer(String(url), headers); return Response.json(body, { status }); };
}
