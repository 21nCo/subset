// The routes of `serve` for pasted keys, allowed browsers and the start at login.
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { get, request as send } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cookieOf, exchange, hostDirectory, noDevFn, startServe } from './serve-fixture.mjs';

const key = 'test-key-one';
const other = 'test-key-two';
const own = { 'X-Subset-Request': '1' };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function start(t, { provider = 'export const answer = () => ({ status: 503, body: {} });', tools = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'su-access-'));
  const at = join(root, 'stand-in');
  await mkdir(at);
  await mkdir(join(root, 'web'));
  await writeFile(join(root, 'web/index.html'), '<!doctype html><title>Usage</title>');
  await writeFile(join(root, 'provider.mjs'), provider);
  const env = { ...process.env, HOME: join(root, 'home'), STAND_IN: at, FAKE_FETCH: pathToFileURL(join(root, 'provider.mjs')).href, SUBSET_USAGE_DATA_DIR: join(root, 'data'), SUBSET_USAGE_WEB_DIR: join(root, 'web'),
    SUBSET_USAGE_PROFILES_FILE: join(root, 'config/profiles.json'), CLAUDE_CONFIG_DIR: join(root, 'claude'), WORK_OPENROUTER_KEY: other,
    NODE_OPTIONS: `${noDevFn} --import=${new URL('stand-ins.mjs', import.meta.url).href}` };
  delete env.SUBSET_COMMAND;
  env.CODEX_HOME = join(env.HOME, '.codex');
  await mkdir(env.HOME);
  // Stand-ins for programs of this computer, found before the real ones.
  await mkdir(join(root, 'bin'));
  for (const [name, code] of Object.entries(tools)) await writeFile(join(root, 'bin', name), `#!/usr/bin/env node\n${code}`, { mode: 0o700 });
  env.PATH = `${join(root, 'bin')}:${env.PATH}`;
  const server = await startServe(env);
  t.after(async () => { await server.stop(); await rm(root, { recursive: true, force: true }); });
  const json = async (...args) => { const response = await server.request(...args); return { status: response.status, body: await response.json().catch(() => null), response }; };
  return { root, at, env, server, json };
}
/** Every file below a folder, except the stand-ins for the key store and the provider. */
async function texts(folder, skip) {
  const found = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !path.startsWith(skip) && entry.name !== 'provider.mjs') found.push([path, await readFile(path, 'utf8')]);
  }
  return found;
}

test('a page without a session can ask, and only the window lets it in', { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t);
  const webkit = { ...own, 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15' };
  assert.deepEqual((await json('/api/access', 'GET', undefined, server.base, webkit)).body, { browser: null, command: 'subset-usage', platform: { darwin: 'mac', win32: 'windows' }[process.platform] ?? 'linux',
    version: JSON.parse(await readFile(join(hostDirectory, 'package.json'), 'utf8')).version });
  // A browser of Chromium is named by its own brand only.
  const chromium = { ...own, 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36' };
  for (const [list, name] of [['"Not)A;Brand";v="99", "Chromium";v="160"', null], ['"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"', 'Chrome']]) {
    assert.equal((await json('/api/access', 'GET', undefined, server.base, { ...chromium, 'Sec-CH-UA': list })).body.browser, name);
  }
  // Only our own page may ask: with its header, its origin and a JSON body.
  assert.equal((await json('/api/browser-request', 'POST', {}, server.base, {})).status, 403);
  assert.equal((await json('/api/browser-request', 'POST', {}, '', webkit)).status, 403);
  assert.equal((await json('/api/browser-request', 'POST', {}, 'http://127.0.0.1:1', webkit)).status, 403);
  assert.equal((await json('/api/browser-request', 'POST', undefined, server.base, webkit)).status, 400);
  await assert.rejects(access(join(at, 'asked')));

  const asked = await json('/api/browser-request', 'POST', {}, server.base, webkit);
  assert.equal(asked.status, 201);
  const { id, number, secret, state } = asked.body;
  assert.equal(state, 'waiting');
  assert.equal(asked.response.headers.get('set-cookie'), null);
  const answer = (sent, method = 'GET') => json(`/api/browser-request/${id}`, method, undefined, server.base, { ...webkit, 'X-Subset-Browser-Request': sent });
  assert.deepEqual((await answer(secret)).body, { state: 'waiting' });
  assert.equal((await answer('wrong')).status, 404);
  await writeFile(join(at, 'confirm'), 'yes');
  let given;
  for (let count = 0; count < 100 && (given = await answer(secret)).body.state === 'waiting'; count++) await wait(50);
  assert.equal(given.body.state, 'yes');
  assert.deepEqual(JSON.parse((await readFile(join(at, 'asked'), 'utf8')).trim()), { name: null, number });
  assert.match(given.response.headers.get('set-cookie'), new RegExp(`^subset_usage_${server.port}=[\\w-]{43}; HttpOnly; SameSite=Strict; Path=/$`));
  assert.equal((await answer(secret)).status, 404);
  const session = { ...webkit, Cookie: cookieOf(given.response), 'X-Subset-Session': given.body.session };
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 200);

  // The browser of the link is another one; it removes this one at once, and undo brings it back.
  await server.signIn();
  const list = (await json('/api/browsers')).body;
  assert.deepEqual([list.lasting, list.update, list.browsers.length], [false, false, 2]);
  assert.deepEqual(Object.keys(list.browsers[0]).sort(), ['addedAt', 'current', 'id', 'lastUsedAt', 'name']);
  const mine = list.browsers.find((item) => item.current);
  const theirs = list.browsers.find((item) => !item.current);
  assert.equal(theirs.name, null);
  assert.equal((await json(`/api/browsers/${mine.id}`, 'DELETE')).status, 400);
  assert.deepEqual((await json(`/api/browsers/${theirs.id}`, 'DELETE')).body, { removed: [theirs.id] });
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 401);
  assert.deepEqual((await json('/api/browsers/restore', 'POST', { ids: [theirs.id] })).body, { restored: [theirs.id] });
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 200);
  assert.deepEqual((await json(`/api/browsers/${theirs.id}`, 'DELETE')).body, { removed: [theirs.id] });
  const restored = await json('/api/browsers/restore', 'POST', { ids: [theirs.id, theirs.id] });
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body, { restored: [theirs.id] });
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 200);
  assert.deepEqual((await json('/api/browsers', 'DELETE', { confirmation: 'others' })).body, { removed: [theirs.id] });
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 401);
  assert.equal((await json('/api/preferences')).status, 200);
});

test('a browser that is removed while its request is answered gets nothing', { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t, { provider: `import { existsSync, writeFileSync } from 'node:fs';
    export const answer = async () => {
      writeFileSync(process.env.STAND_IN + '/reading', '');
      while (!existsSync(process.env.STAND_IN + '/go')) await new Promise((resolve) => setTimeout(resolve, 20));
      return { body: { data: { total_credits: 10, total_usage: 4 } } };
    };` });
  await server.signIn();
  const { id: account } = (await json('/api/profiles', 'POST', { provider: 'openrouter', label: 'Work', credentials: { key: 'WORK_OPENROUTER_KEY' } })).body;
  const asked = (await json('/api/browser-request', 'POST', {}, server.base, own)).body;
  await writeFile(join(at, 'confirm'), 'yes');
  let given;
  do { await wait(20); given = await json(`/api/browser-request/${asked.id}`, 'GET', undefined, server.base, { ...own, 'X-Subset-Browser-Request': asked.secret }); } while (given.body.state === 'waiting');
  const session = { ...own, Cookie: cookieOf(given.response), 'X-Subset-Session': given.body.session };
  const reading = json('/api/status', 'GET', undefined, server.base, session);
  while (!await access(join(at, 'reading')).then(() => true, () => false)) await wait(20);
  // A new key that the provider is still asked about.
  const saving = json(`/api/profiles/${account}/keys`, 'PUT', { keys: { key } }, server.base, session);
  await wait(300);
  assert.equal((await json('/api/browsers', 'DELETE', { confirmation: 'others' })).body.removed.length, 1);
  await writeFile(join(at, 'go'), '');
  const answer = await reading;
  assert.equal(answer.status, 401);
  assert.deepEqual(Object.keys(answer.body).sort(), ['command', 'error']);
  assert.equal((await saving).status, 401);
  assert.deepEqual((await json('/api/profiles')).body.profiles[0].credentials, { key: 'WORK_OPENROUTER_KEY' });
  assert.equal((await json('/api/status')).body.accounts.length, 1);
});

test('a browser that is removed while its request still arrives changes nothing and does not come back', { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t);
  await server.signIn();
  const { id: account } = (await json('/api/profiles', 'POST', { provider: 'openrouter', label: 'Work', credentials: { key: 'WORK_OPENROUTER_KEY' } })).body;
  const asked = (await json('/api/browser-request', 'POST', {}, server.base, own)).body;
  await writeFile(join(at, 'confirm'), 'yes');
  let given;
  do { await wait(20); given = await json(`/api/browser-request/${asked.id}`, 'GET', undefined, server.base, { ...own, 'X-Subset-Browser-Request': asked.secret }); } while (given.body.state === 'waiting');
  const session = { ...own, Cookie: cookieOf(given.response), 'X-Subset-Session': given.body.session };
  const { id } = (await json('/api/browsers', 'GET', undefined, server.base, session)).body.browsers.find((item) => item.current);
  // The headers arrive while the browser is still allowed, the rest only after it was removed.
  const held = ([method, path, body]) => {
    const text = JSON.stringify(body);
    const request = send(server.base + path, { method, headers: { ...session, Origin: server.base, 'Content-Type': 'application/json', 'Content-Length': text.length } });
    const answer = once(request, 'response').then(([response]) => { response.resume(); return response.statusCode; });
    request.write(text.slice(0, 1));
    return { finish: () => request.end(text.slice(1)), answer };
  };
  const calls = [
    ['POST', '/api/browsers/restore', { ids: [id] }],
    ['DELETE', '/api/browsers', { confirmation: 'others' }],
    ['PATCH', `/api/profiles/${account}`, { label: 'Changed' }],
    ['PUT', `/api/profiles/${account}/keys`, { keys: { key }, unchecked: true }],
    ['DELETE', `/api/profiles/${account}`, { confirmation: account }],
  ].map(held);
  await wait(300);
  assert.deepEqual((await json(`/api/browsers/${id}`, 'DELETE')).body, { removed: [id] });
  for (const call of calls) call.finish();
  assert.deepEqual(await Promise.all(calls.map(({ answer }) => answer)), calls.map(() => 401));
  assert.equal((await json('/api/status', 'GET', undefined, server.base, session)).status, 401);
  const { body: { browsers } } = await json('/api/browsers');
  assert.deepEqual(browsers.map((item) => item.current), [true]);
  const [profile] = (await json('/api/profiles')).body.profiles;
  assert.deepEqual([profile.id, profile.label, profile.credentials], [account, 'Work', { key: 'WORK_OPENROUTER_KEY' }]);
});

test('a removal and the last step of saving a key take turns', { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t);
  await server.signIn();
  const { id: account } = (await json('/api/profiles', 'POST', { provider: 'openrouter', label: 'Work', credentials: { key: 'WORK_OPENROUTER_KEY' } })).body;
  await writeFile(join(at, 'confirm'), 'yes');
  const there = (file) => access(join(at, file)).then(() => true, () => false);
  /** Another browser saves a key, and is removed while the store has not answered this call yet. */
  async function removedDuring(call) {
    const asked = (await json('/api/browser-request', 'POST', {}, server.base, own)).body;
    let given;
    do { await wait(20); given = await json(`/api/browser-request/${asked.id}`, 'GET', undefined, server.base, { ...own, 'X-Subset-Browser-Request': asked.secret }); } while (given.body.state === 'waiting');
    const session = { ...own, Cookie: cookieOf(given.response), 'X-Subset-Session': given.body.session };
    await rm(join(at, 'held'), { force: true });
    await writeFile(join(at, `hold-${call}`), '');
    const saving = json(`/api/profiles/${account}/keys`, 'PUT', { keys: { key }, unchecked: true }, server.base, session);
    while (!await there('held')) await wait(20);
    let confirmed = false;
    const removal = json('/api/browsers', 'DELETE', { confirmation: 'others' }).then((answer) => { confirmed = true; return answer; });
    await wait(300);
    // It is out at once, but the page says so only when nothing of it can be saved any more.
    assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 401);
    assert.equal(confirmed, false);
    await rm(join(at, `hold-${call}`));
    assert.equal((await removal).body.removed.length, 1);
    const kept = (await json('/api/profiles')).body.profiles[0];
    assert.equal((await saving).status, 401);
    assert.deepEqual((await json('/api/profiles')).body.profiles[0], kept);
    return kept;
  }
  // Removed before the key is stored: nothing of it is saved.
  assert.deepEqual((await removedDuring('available')).credentials, { key: 'WORK_OPENROUTER_KEY' });
  assert.equal(await there('keys.json'), false);
  // The key was being stored already, so it stays.
  assert.match((await removedDuring('set')).storedKeys.key.since, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(Object.values(JSON.parse(await readFile(join(at, 'keys.json'), 'utf8'))), [key]);
});

/** The headers of another browser that the window lets in. */
async function letIn({ at, server, json }) {
  const asked = (await json('/api/browser-request', 'POST', {}, server.base, own)).body;
  await writeFile(join(at, 'confirm'), 'yes');
  let given;
  do { await wait(20); given = await json(`/api/browser-request/${asked.id}`, 'GET', undefined, server.base, { ...own, 'X-Subset-Browser-Request': asked.secret }); } while (given.body.state === 'waiting');
  return { ...own, Cookie: cookieOf(given.response), 'X-Subset-Session': given.body.session };
}
async function until(done) { while (!await done()) await wait(20); }

async function reached(path) {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (await access(path).then(() => true, () => false)) return;
    await wait(20);
  }
  assert.fail(`Did not reach ${path}`);
}

test('reopening an approved request leaves its one session for the poll', { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t);
  await server.signIn();
  const asked = (await json('/api/browser-request', 'POST', {}, server.base, own)).body;
  await writeFile(join(at, 'confirm'), 'yes');
  const headers = { ...own, 'X-Subset-Browser-Request': asked.secret };
  const path = `/api/browser-request/${asked.id}`;
  let shown;
  for (let attempt = 0; attempt < 100; attempt++) {
    shown = await json(path + '/show', 'POST', {}, server.base, headers);
    if (shown.body.state === 'yes') break;
    await wait(20);
  }
  assert.deepEqual(shown.body, { state: 'yes' });
  assert.equal(shown.response.headers.get('set-cookie'), null);
  const polled = await json(path, 'GET', undefined, server.base, headers);
  assert.equal(polled.body.state, 'yes');
  assert.ok(polled.body.session);
  assert.equal((await json(path, 'GET', undefined, server.base, headers)).status, 404);
  assert.equal((await json('/api/browsers')).body.browsers.length, 2);
});

test('a revoked browser cannot change consent after reading preferences', { timeout: 30_000 }, async (t) => {
  const used = await start(t, { provider: `import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const { readFile } = fs.promises;
    const at = process.env.STAND_IN;
    fs.promises.readFile = async (path, ...args) => {
      if (String(path).endsWith('usage-preferences.json') && fs.existsSync(at + '/hold')) {
        fs.writeFileSync(at + '/held', '');
        while (fs.existsSync(at + '/hold')) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return readFile(path, ...args);
    };
    syncBuiltinESMExports();
    export const answer = () => ({ status: 503, body: {} });` });
  const { at, server, json } = used;
  await server.signIn();
  const session = await letIn(used);
  await writeFile(join(at, 'hold'), '');
  const editing = json('/api/preferences', 'PUT', { localCredentials: true }, server.base, session);
  try {
    await reached(join(at, 'held'));
    assert.equal((await json('/api/browsers', 'DELETE', { confirmation: 'others' })).body.removed.length, 1);
  } finally { await rm(join(at, 'hold')); }
  assert.equal((await editing).status, 401);
  assert.deepEqual((await json('/api/preferences')).body, { localCredentials: false, localCredentialsChosen: false });
});

test('a revoked browser cannot spend a reset after Codex has read its credits', { timeout: 30_000, skip: process.platform === 'win32' }, async (t) => {
  const used = await start(t, { tools: { codex: `import { existsSync, writeFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const at = process.env.STAND_IN;
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (id === undefined) continue;
      if (method === 'account/rateLimits/read') {
        writeFileSync(at + '/held', '');
        while (!existsSync(at + '/go')) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (method === 'account/rateLimitResetCredit/consume') writeFileSync(at + '/spent', '');
      console.log(JSON.stringify({ id, result: { outcome: 'reset' } }));
    }` } });
  const { at, env, server, json } = used;
  await mkdir(env.CODEX_HOME);
  await mkdir(join(used.root, 'config'), { recursive: true });
  await writeFile(env.SUBSET_USAGE_PROFILES_FILE, JSON.stringify([{ id: 'chat', codexHome: env.CODEX_HOME }]));
  await server.signIn();
  assert.equal((await json('/api/preferences', 'PUT', { localCredentials: true })).status, 200);
  const session = await letIn(used);
  const idempotencyKey = '00000000-0000-4000-8000-000000000001';
  const resetting = json('/api/profiles/chat/reset', 'POST', { idempotencyKey }, server.base, session);
  try {
    await reached(join(at, 'held'));
    assert.equal((await json('/api/browsers', 'DELETE', { confirmation: 'others' })).body.removed.length, 1);
  } finally { await writeFile(join(at, 'go'), ''); }
  assert.equal((await resetting).status, 401);
  await assert.rejects(access(join(at, 'spent')), { code: 'ENOENT' });
  assert.deepEqual((await json('/api/profiles/chat/reset', 'POST', { idempotencyKey })).body, { outcome: 'reset' });
  await access(join(at, 'spent'));
});

test('a browser that is removed while its removal of an account waits removes nothing', { timeout: 30_000 }, async (t) => {
  const used = await start(t);
  const { at, server, json } = used;
  await server.signIn();
  const { id: account } = (await json('/api/profiles', 'POST', { provider: 'openrouter', label: 'Work', credentials: { key: 'WORK_OPENROUTER_KEY' } })).body;
  const session = await letIn(used);
  // A key that is being stored holds the queue.
  await writeFile(join(at, 'hold-set'), '');
  const saving = json(`/api/profiles/${account}/keys`, 'PUT', { keys: { key }, unchecked: true });
  await until(() => access(join(at, 'held')).then(() => true, () => false));
  const removing = json(`/api/profiles/${account}`, 'DELETE', { confirmation: account }, server.base, session);
  await wait(300);
  const out = json('/api/browsers', 'DELETE', { confirmation: 'others' });
  await until(async () => (await json('/api/preferences', 'GET', undefined, server.base, session)).status === 401);
  await rm(join(at, 'hold-set'));
  assert.equal((await saving).status, 200);
  assert.equal((await removing).status, 401);
  assert.equal((await out).body.removed.length, 1);
  assert.deepEqual((await json('/api/profiles')).body.profiles.map((item) => item.id), [account]);
  assert.deepEqual(Object.values(JSON.parse(await readFile(join(at, 'keys.json'), 'utf8'))), [key]);
  // A browser that is still allowed removes it.
  assert.equal((await json(`/api/profiles/${account}`, 'DELETE', { confirmation: account })).status, 200);
  assert.deepEqual((await json('/api/profiles')).body.profiles, []);
});

test('a browser that is removed while its clearing of the history waits clears nothing', { timeout: 30_000 }, async (t) => {
  // The write of one history waits for `hold-write`, that of the other does not; the provider for `hold-read`.
  const used = await start(t, { provider: `import fs, { existsSync, writeFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const hold = async (name) => { while (existsSync(process.env.STAND_IN + '/hold-' + name)) { writeFileSync(process.env.STAND_IN + '/held-' + name, ''); await new Promise((resolve) => setTimeout(resolve, 20)); } };
    const { rename } = fs.promises;
    fs.promises.rename = async (from, to) => { if (String(to).endsWith('usage-measures.json')) await hold('write'); return rename(from, to); };
    syncBuiltinESMExports();
    process.env.HOME_OPENROUTER_KEY = 'test-key-three';
    export const answer = async () => { await hold('read'); return { body: { data: { total_credits: 10, total_usage: 4 } } }; };` });
  const { at, server, json } = used;
  await server.signIn();
  const add = async (label, name) => (await json('/api/profiles', 'POST', { provider: 'openrouter', label, credentials: { key: name } })).body.id;
  const recorded = async () => Object.keys((await json('/api/measure-history')).body.series).sort();
  const held = (name) => until(() => access(join(at, `held-${name}`)).then(() => true, () => false));
  const first = await add('Work', 'WORK_OPENROUTER_KEY');
  const session = await letIn(used);
  await writeFile(join(at, 'hold-write'), '');
  const writing = json('/api/status');
  await held('write');
  // A second read has begun too, and its points must still be saved.
  await writeFile(join(at, 'hold-read'), '');
  const second = await add('Home', 'HOME_OPENROUTER_KEY');
  const reading = json('/api/status');
  await held('read');
  const clearing = json('/api/history', 'DELETE', undefined, server.base, session);
  await wait(300);
  assert.equal((await json('/api/browsers', 'DELETE', { confirmation: 'others' })).body.removed.length, 1);
  await rm(join(at, 'hold-write'));
  assert.equal((await clearing).status, 401);
  await writing;
  assert.deepEqual(await recorded(), [first]);
  await access(join(used.root, 'data/usage-history.json'));
  await rm(join(at, 'hold-read'));
  await reading;
  assert.deepEqual(await recorded(), [first, second].sort());
  // A browser that is still allowed clears it.
  assert.equal((await json('/api/history', 'DELETE')).status, 200);
  assert.deepEqual(await recorded(), []);
});

test('a browser that is removed while its request asks Codex or Claude Code adds no account', { timeout: 30_000 }, async (t) => {
  const held = (name) => `import { existsSync, writeFileSync } from 'node:fs'; import readline from 'node:readline';
const go = async () => { writeFileSync(process.env.STAND_IN + '/asked-${name}', ''); while (!existsSync(process.env.STAND_IN + '/go')) await new Promise((resolve) => setTimeout(resolve, 20)); };
`;
  const { root, at, server, json } = await start(t, { tools: {
    claude: `${held('claude')}await go(); process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }));`,
    codex: `${held('codex')}for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line); if (!message.id) continue; let result = {};
  if (message.method === 'account/read') { await go(); result = { account: { type: 'chatgpt', planType: 'plus', email: 'person@example.test' } }; }
  if (message.method === 'account/rateLimits/read') result = { rateLimits: { primary: { usedPercent: 20 } } };
  process.stdout.write(JSON.stringify({ id: message.id, result }) + '\\n');
}`,
  } });
  await mkdir(join(root, 'claude'));
  await mkdir(join(root, 'home/.codex'));
  await server.signIn();
  assert.equal((await json('/api/preferences', 'PUT', { localCredentials: true })).status, 200);
  await writeFile(join(at, 'confirm'), 'yes');
  const there = (file) => access(join(at, file)).then(() => true, () => false);
  const saved = async () => JSON.parse(await readFile(join(root, 'config/profiles.json'), 'utf8').catch(() => '[]')).map((item) => item.id);
  const calls = { claude: '/api/profiles/claude-default', codex: '/api/profiles/current' };
  for (const [name, path] of Object.entries(calls)) {
    const asked = (await json('/api/browser-request', 'POST', {}, server.base, own)).body;
    let given;
    do { await wait(20); given = await json(`/api/browser-request/${asked.id}`, 'GET', undefined, server.base, { ...own, 'X-Subset-Browser-Request': asked.secret }); } while (given.body.state === 'waiting');
    const adding = json(path, 'POST', undefined, server.base, { ...own, Cookie: cookieOf(given.response), 'X-Subset-Session': given.body.session });
    while (!await there(`asked-${name}`)) await wait(20);
    assert.equal((await json('/api/browsers', 'DELETE', { confirmation: 'others' })).body.removed.length, 1);
    await writeFile(join(at, 'go'), '');
    assert.equal((await adding).status, 401);
    assert.deepEqual(await saved(), [], name);
    await rm(join(at, 'go'));
  }
  // The same two requests of a browser that is still allowed.
  await writeFile(join(at, 'go'), '');
  for (const path of Object.values(calls)) assert.equal((await json(path, 'POST')).status, 201);
  assert.deepEqual(await saved(), ['claude_default', 'current']);
});

test('a service worker of an earlier program is cleared, and nothing else is', { timeout: 30_000 }, async (t) => {
  const { server } = await start(t);
  const cleared = await server.request('/sw.js', 'GET', undefined, '', { 'Service-Worker': 'script' });
  assert.deepEqual([cleared.status, cleared.headers.get('clear-site-data'), cleared.headers.get('cache-control')], [404, '"storage"', 'no-store']);
  assert.deepEqual(await cleared.json(), { schemaVersion: 1, error: { code: 'not_found', message: 'Not found' } });
  for (const [path, status] of [['/', 200], ['/sw.js', 404], ['/api/status', 403]]) {
    const plain = await server.request(path, 'GET', undefined, '', {});
    assert.deepEqual([plain.status, plain.headers.get('clear-site-data')], [status, null]);
  }
  const [foreign] = await once(get({ port: server.port, host: '127.0.0.1', path: '/sw.js', headers: { Host: 'other.localhost', 'Service-Worker': 'script' } }), 'response');
  foreign.resume();
  assert.deepEqual([foreign.statusCode, foreign.headers['clear-site-data']], [403, undefined]);
});

test('three refused windows pause the question, and the link still works', { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t);
  await writeFile(join(at, 'confirm'), 'no');
  for (let count = 0; count < 3; count++) {
    const { id, secret } = (await json('/api/browser-request', 'POST', {}, server.base, own)).body;
    let answer;
    do { await wait(20); answer = (await json(`/api/browser-request/${id}`, 'GET', undefined, server.base, { ...own, 'X-Subset-Browser-Request': secret })).body; } while (answer.state === 'waiting');
    assert.deepEqual(answer, { state: 'no' });
  }
  const paused = await json('/api/browser-request', 'POST', {}, server.base, own);
  assert.equal(paused.status, 429);
  assert.equal(paused.body.state, 'paused');
  assert.ok(Date.parse(paused.body.retryAt) > Date.now());
  assert.equal((await exchange(server.link)).status, 200);
});

const openRouter = `export const answer = (url, headers) => {
  const key = (headers.Authorization ?? '').replace('Bearer ', '');
  if (key === 'test-key-refused') return { status: 401, body: {} };
  if (url.endsWith('/credits')) return { body: { data: { total_credits: 10, total_usage: 4 } } };
  return { status: 403, body: {} };
};`;

test('a pasted key goes to the key store only, and never comes back', { timeout: 60_000 }, async (t) => {
  const { root, at, env, server, json } = await start(t, { provider: openRouter });
  await server.signIn();
  const answers = [];
  const ask = async (...args) => { const answer = await json(...args); answers.push(JSON.stringify(answer.body)); return answer; };
  assert.equal((await ask('/api/key-store')).body.ok, true);
  const body = { provider: 'openrouter', label: 'Work' };
  const slot = Object.keys((await json('/api/variables')).body.openrouter)[0];
  body.keys = { [slot]: ` ${key}\n` };
  assert.deepEqual((await ask('/api/profiles/check', 'POST', { ...body, keys: { [slot]: 'test-key-refused' } })).body.errors.some(({ kind }) => kind === 'key_rejected'), true);
  assert.equal((await ask('/api/profiles/check', 'POST', body)).body.gives.includes('credit'), true);
  await assert.rejects(access(join(at, 'keys.json')));
  const added = await ask('/api/profiles', 'POST', body);
  assert.equal(added.status, 201);
  const { id } = added.body;
  assert.deepEqual(Object.values(JSON.parse(await readFile(join(at, 'keys.json'), 'utf8'))), [key]);
  const profile = async () => (await ask('/api/profiles')).body.profiles.find((item) => item.id === id);
  assert.match((await profile()).storedKeys[slot].since, /^\d{4}-\d\d-\d\d$/);
  assert.equal((await profile()).credentials?.[slot], undefined);
  const reading = (await ask('/api/status')).body.accounts.find((item) => item.id === id);
  assert.ok(['ok', 'partial'].includes(reading.state), JSON.stringify(reading));

  // A refused new key changes nothing; an accepted one takes the old one's place.
  const refused = await ask(`/api/profiles/${id}/keys`, 'PUT', { keys: { [slot]: 'test-key-refused' } });
  assert.equal(refused.body.saved, false);
  assert.deepEqual(Object.values(JSON.parse(await readFile(join(at, 'keys.json'), 'utf8'))), [key]);
  assert.equal((await ask(`/api/profiles/${id}/keys`, 'PUT', { keys: { [slot]: other } })).body.saved, true);
  assert.deepEqual(Object.values(JSON.parse(await readFile(join(at, 'keys.json'), 'utf8'))), [other]);

  // A locked store says so with a code, and keeps the account.
  await writeFile(join(at, 'locked'), '');
  const locked = await ask(`/api/profiles/${id}/keys`, 'PUT', { keys: { [slot]: key } });
  assert.deepEqual([locked.status >= 400, locked.body.code], [true, 'key_store_locked']);
  await rm(join(at, 'locked'));

  // The other commands read the same store.
  const run = spawnSync(process.execPath, ['src/server.mjs', 'status'], { cwd: hostDirectory, env, encoding: 'utf8' });
  assert.ok(['ok', 'partial'].includes(JSON.parse(run.stdout).accounts.find((item) => item.id === id).state), run.stdout);

  assert.equal((await ask(`/api/profiles/${id}/keys`, 'DELETE', { confirmation: id })).body.removed, true);
  assert.deepEqual((await profile()).storedKeys[slot], { removed: true });
  assert.deepEqual(JSON.parse(await readFile(join(at, 'keys.json'), 'utf8')), {});
  await ask(`/api/profiles/${id}/keys`, 'PUT', { keys: { [slot]: key } });
  assert.equal((await ask(`/api/profiles/${id}`, 'DELETE', { confirmation: id })).status, 200);
  assert.deepEqual(JSON.parse(await readFile(join(at, 'keys.json'), 'utf8')), {});

  // A variable's key is copied by one click, and the account goes on.
  const variable = await ask('/api/profiles', 'POST', { provider: 'openrouter', credentials: { [slot]: 'WORK_OPENROUTER_KEY' } });
  assert.equal((await ask(`/api/profiles/${variable.body.id}/keys`, 'PUT', { fromVariables: true })).body.saved, true);
  const copied = (await ask('/api/profiles')).body.profiles.find((item) => item.id === variable.body.id);
  assert.deepEqual(copied.storedKeys[slot].variable, { name: 'WORK_OPENROUTER_KEY', same: true });

  const everything = [...answers.map((text, index) => [`answer ${index}`, text]), ['stdout', server.stdout()], ['stderr', server.stderr()], ['status', run.stdout + run.stderr], ...await texts(root, at)];
  for (const [name, text] of everything) for (const secret of [key, other, 'test-key-refused', '_STORED_'].slice(0, name.includes('usage-accounts.json') ? 3 : 4)) assert.ok(!text.includes(secret), `${name} holds ${secret}`);
});

for (const scoped of [false, true]) test(`checked Vercel key save requires its own budget answer (scope: ${scoped})`, { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t, { provider: `
  process.env.TEST_AI_GATEWAY_API_KEY = 'test-key-variable-gateway';
  process.env.TEST_VERCEL_TOKEN = 'test-key-variable-team';
  export const answer = (url, headers) => {
    if (url === 'https://ai-gateway.vercel.sh/v1/credits') return { body: { balance: '12' } };
    if (url.startsWith('https://api.vercel.com/ai-gateway/budgets/list')) {
      return ['Bearer test-key-good-team', 'Bearer test-key-two'].includes(headers.Authorization) ? { body: { budgets: [] } } : { status: 401, body: {} };
    }
    throw new Error('Unexpected provider request');
  };` });
  await server.signIn();
  const added = await json('/api/profiles', 'POST', { provider: 'vercel-ai-gateway', keys: { gateway: key, ...(scoped ? { team: other } : {}) },
    ...(scoped ? { scope: 'team_example' } : {}) });
  assert.equal(added.status, 201);
  const path = `/api/profiles/${added.body.id}/keys`;
  const stored = () => readFile(join(at, 'keys.json'), 'utf8');
  const before = await stored();
  const response = await json(path, 'PUT', { keys: { team: 'test-key-refused' } });
  assert.equal(response.status, 200);
  assert.equal(response.body.saved, false);
  assert.ok(response.body.check.errors.some(({ kind }) => kind === 'wrong_scope'));
  assert.equal(await stored(), before);
  if (scoped) assert.equal((await json(path, 'PUT', { keys: { team: 'test-key-good-team' } })).body.saved, true);
  else {
    // With the ID beside it the token can be tried, and both are saved together.
    const other = await json('/api/profiles', 'POST', { provider: 'vercel-ai-gateway', keys: { gateway: 'test-key-gateway-two' } });
    const save = (team) => json(`/api/profiles/${other.body.id}/keys`, 'PUT', { keys: { team }, scope: 'team_example' });
    const scopeOf = async () => (await json('/api/profiles')).body.profiles.find(({ id }) => id === other.body.id).scope;
    assert.equal((await save('test-key-refused')).body.saved, false);
    assert.equal(await scopeOf(), undefined);
    assert.equal((await save('test-key-good-team')).body.saved, true);
    assert.equal(await scopeOf(), 'team_example');
  }
  assert.equal((await json(path, 'PUT', { keys: { team: 'test-key-refused' }, unchecked: true })).body.saved, true);
  if (!scoped) {
    const added = await json('/api/profiles', 'POST', { provider: 'vercel-ai-gateway',
      credentials: { gateway: 'TEST_AI_GATEWAY_API_KEY', team: 'TEST_VERCEL_TOKEN' } });
    assert.equal(added.status, 201);
    const copied = await json(`/api/profiles/${added.body.id}/keys`, 'PUT', { fromVariables: true });
    assert.equal(copied.body.saved, true);
  }
});

for (const reason of ['locked', 'refused', 'failed', 'unavailable']) test(`a valid Team ID keeps the key store diagnosis (${reason})`, { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t);
  await server.signIn();
  const added = await json('/api/profiles', 'POST', { provider: 'vercel-ai-gateway', keys: { gateway: key } });
  assert.equal(added.status, 201);
  const stored = () => readFile(join(at, 'keys.json'), 'utf8');
  const before = await stored();
  await writeFile(join(at, 'read-error'), reason);
  const result = await json(`/api/profiles/${added.body.id}/keys`, 'PUT', { scope: 'team_example', keys: { team: other } });
  assert.equal(result.body.code, `key_store_${reason}`);
  assert.equal(result.status, 400);
  const listed = (await json('/api/profiles')).body.profiles.find(({ id }) => id === added.body.id);
  assert.equal(listed.scope, undefined);
  assert.equal(await stored(), before);
});

test('a check that nobody answered is made again, an answered one is not', { timeout: 30_000 }, async (t) => {
  const { at, server, json } = await start(t, { provider: `import { appendFileSync, existsSync } from 'node:fs';
    export const answer = () => {
      appendFileSync(process.env.STAND_IN + '/asked', 'x');
      return existsSync(process.env.STAND_IN + '/up') ? { body: { data: { total_credits: 10, total_usage: 4 } } } : { status: 503, body: {} };
    };` });
  await server.signIn();
  const check = async () => (await json('/api/profiles/check', 'POST', { provider: 'openrouter', keys: { key } })).body;
  assert.ok((await check()).errors.some(({ kind }) => kind === 'provider_down'));
  await writeFile(join(at, 'up'), '');
  const answered = await check();
  assert.deepEqual([answered.gives.includes('credit'), answered.errors.some(({ kind }) => kind === 'provider_down')], [true, false]);
  const count = async () => (await readFile(join(at, 'asked'), 'utf8')).length;
  const before = await count();
  assert.deepEqual(await check(), answered);
  assert.equal(await count(), before);
});

test('the teams of a pasted Vercel token are listed by name', { timeout: 30_000 }, async (t) => {
  const { server, json } = await start(t, { provider: `export const answer = (url, headers) => headers.Authorization === 'Bearer test-key-one' && url.startsWith('https://api.vercel.com/v2/teams')
    ? { body: { teams: [{ id: 'team_Example1', name: 'Northwind' }, { id: '../x', name: 'Bad' }] } } : { status: 403, body: {} };` });
  await server.signIn();
  assert.deepEqual((await json('/api/teams', 'POST', { provider: 'vercel', keys: { team: key } })).body, { teams: [{ id: 'team_Example1', name: 'Northwind' }] });
  assert.deepEqual((await json('/api/teams', 'POST', { provider: 'vercel-ai-gateway', keys: { team: other } })).body, { teams: null });
  assert.deepEqual((await json('/api/teams', 'POST', { provider: 'openrouter', keys: { team: key } })).body, { teams: null });
});

test('the start at login is off, is offered once and writes only below the home folder of this run', { timeout: 30_000 }, async (t) => {
  const { env, server, json } = await start(t);
  await server.signIn();
  const first = (await json('/api/login-start')).body;
  const folder = join(env.HOME, 'Library/LaunchAgents');
  await assert.rejects(readdir(folder));
  if (process.platform !== 'darwin') { assert.deepEqual(first, { supported: false, on: false, reason: 'platform', offer: false }); return; }
  assert.deepEqual(first, { supported: true, on: false, offer: true });
  assert.deepEqual((await json('/api/login-start', 'PUT', { offerAnswered: true })).body, { supported: true, on: false, offer: false });
  assert.deepEqual((await json('/api/login-start', 'PUT', { on: true })).body, { supported: true, on: true, offer: false });
  assert.deepEqual(await readdir(folder), ['dev.subset.usage.plist']);
  assert.deepEqual((await json('/api/login-start', 'PUT', { on: false })).body, { supported: true, on: false, offer: false });
  assert.deepEqual(await readdir(folder), []);
  assert.equal((await json('/api/login-start', 'PUT', { on: 'yes' })).status, 400);
});

test('nothing of this is answered without a session', { timeout: 30_000 }, async (t) => {
  const { json, server } = await start(t);
  const id = '00000000-0000-4000-8000-000000000001';
  for (const [method, path, body] of [['GET', '/api/key-store'], ['GET', '/api/browsers'], ['GET', '/api/login-start'], ['PUT', '/api/login-start', { on: true }], ['POST', '/api/teams', { provider: 'vercel' }],
    ['PUT', '/api/profiles/x/keys', { keys: {} }], ['DELETE', '/api/profiles/x/keys', { confirmation: 'x' }], ['DELETE', '/api/browsers', { confirmation: 'others' }], ['DELETE', `/api/browsers/${id}`], ['POST', '/api/browsers/restore', { ids: [id] }]]) {
    assert.equal((await json(path, method, body, server.base, own)).status, 401, `${method} ${path}`);
  }
});
