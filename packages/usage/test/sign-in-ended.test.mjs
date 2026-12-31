// SET-366: a sign-in whose saved access ran out is renewed by its tool; a refused one needs the person to sign in again.
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runnerImport } from 'vite';
import { readCursorLocalProfile } from '../dist/cursor-local.js';
import { usageText } from '../dist/index.js';
import { classified } from '../dist/providers/present.js';
import { registry } from '../dist/providers/registry.js';

const load = async (file) => (await runnerImport(fileURLToPath(new URL(`../src/dashboard/${file}.ts`, import.meta.url)), { configFile: false })).module;
const { liveAccount } = await load('live');
const m = await load('model');
const now = Date.now();
const HOUR = 3_600_000;
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const dated = (end) => jwt(end ? { exp: end / 1000 } : {});
const context = (entries) => ({ localCredentials: true, entries: async () => entries, now: () => now, claudeAuth: () => ({ value: Promise.resolve({ loggedIn: true, authMethod: 'claude.ai', email: 'dev@example.com' }), at: now }),
  bindClaudeIdentity: async (_, snapshot) => snapshot, throttled: (_key, _interval, read) => read(), forgetLive() {} });
const folder = async (t) => { const dir = await mkdtemp(join(tmpdir(), 'subset-ended-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const profile = (provider, more = {}) => ({ id: 'one', label: 'Work', provider, ...more });

/** Each tool that keeps an access with an end: how its account is read when that access ends at `end`, or names no end. */
const tools = {
  'claude-code': ['Claude Code', async (t, end) => {
    const dir = await folder(t);
    await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'test-access', ...(end ? { expiresAt: end } : {}) } }));
    return registry['claude-code'].read(profile('claude-code', { claudeConfigDir: dir, snapshotFile: join(dir, 'none.json') }), context());
  }],
  // The adapter would look into this computer's own Cursor, so only its reader runs here.
  'cursor-local': ['Cursor', async (_t, end) => classified(await readCursorLocalProfile(profile('cursor-local'), { readSecret: async () => dated(end), readState: async () => null }),
    { cursor_token_expired: 'key_rejected', cursor_unauthorized: 'key_rejected', cursor_sign_in_unclear: 'key_rejected' })],
  'factory-droid': ['Droid', async (t, end) => {
    const home = await folder(t); const key = randomBytes(32); const iv = randomBytes(16); const cipher = createCipheriv('aes-256-gcm', key, iv);
    const text = Buffer.concat([cipher.update(JSON.stringify({ access_token: dated(end) })), cipher.final()]);
    await mkdir(join(home, '.factory'));
    await writeFile(join(home, '.factory', 'auth.v2.file'), [iv, cipher.getAuthTag(), text].map((part) => part.toString('base64')).join(':'));
    await writeFile(join(home, '.factory', 'auth.v2.key'), key.toString('base64'));
    return registry['factory-droid'].read(profile('factory-droid', { factoryHome: home }), context());
  }],
};
for (const [id, name] of [['pi', 'Pi'], ['opencode', 'OpenCode'], ['omp', 'omp'], ['hermes', 'Hermes']]) for (const login of ['claude', 'chatgpt']) {
  tools[`${id} ${login}`] = [name, (_t, end) => registry[id].read(profile(id, { login }), context([{ kind: login, token: 'test-access', accountId: null, expires: end ?? null, reloginRequired: false }]))];
}

for (const [id, [name, read]] of Object.entries(tools)) test(`${id}: ran out, refused, and not known which`, async (t) => {
  let asked = 0;
  t.mock.method(globalThis, 'fetch', async () => { asked++; return new Response('{}', { status: 401 }); });
  for (const [end, state, label, why, requests] of [
    [now - 1000, 'sign-in-ran-out', 'Sign-in ran out', `open ${name}`, 0],
    [now + HOUR, 'sign-in-refused', 'Sign-in refused', 'sign in again', 1],
    [undefined, 'sign-in-ran-out', 'Sign-in ran out', `open ${name} or sign in again`, 1],
  ]) {
    asked = 0;
    const account = await read(t, end);
    assert.equal(asked, requests, `${end}`);
    // Alone, and beside values from before.
    for (const observedAt of [null, new Date(now - 2 * HOUR).toISOString()]) {
      const shown = liveAccount({ ...account, observedAt }, undefined, now);
      assert.deepEqual([shown.state, m.STATE[shown.state].label, shown.why], [state, label, why]);
      assert.equal(shown.problem, account.errors[0].message);
      assert.equal(m.outdated(shown), true);
    }
    const said = usageText({ schemaVersion: 1, accounts: [{ ...account, observedAt: new Date(now - 2 * HOUR).toISOString() }] }, new Date(now));
    assert.match(said, new RegExp(`; ${label}[;)]`));
  }
});
