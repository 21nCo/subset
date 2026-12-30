// The routes of `serve` for pasted keys, allowed browsers and the start at login.
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cookieOf, exchange, hostDirectory, noDevFn, startServe } from './serve-fixture.mjs';

const key = 'test-key-one';
const other = 'test-key-two';
const own = { 'X-Subset-Request': '1' };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function start(t, { provider = 'export const answer = () => ({ status: 503, body: {} });' } = {}) {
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
  await mkdir(env.HOME);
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
  const safari = { ...own, 'User-Agent': 'Mozilla/5.0 Version/18.0 Safari/605.1.15' };
  assert.deepEqual((await json('/api/access', 'GET', undefined, server.base, safari)).body, { browser: 'Safari', command: 'subset-usage', platform: { darwin: 'mac', win32: 'windows' }[process.platform] ?? 'linux' });
  // Only our own page may ask: with its header, its origin and a JSON body.
  assert.equal((await json('/api/browser-request', 'POST', {}, server.base, {})).status, 403);
  assert.equal((await json('/api/browser-request', 'POST', {}, '', safari)).status, 403);
  assert.equal((await json('/api/browser-request', 'POST', {}, 'http://127.0.0.1:1', safari)).status, 403);
  assert.equal((await json('/api/browser-request', 'POST', undefined, server.base, safari)).status, 400);
  await assert.rejects(access(join(at, 'asked')));

  const asked = await json('/api/browser-request', 'POST', {}, server.base, safari);
  assert.equal(asked.status, 201);
  const { id, number, secret, state } = asked.body;
  assert.equal(state, 'waiting');
  assert.equal(asked.response.headers.get('set-cookie'), null);
  const answer = (sent, method = 'GET') => json(`/api/browser-request/${id}`, method, undefined, server.base, { ...safari, 'X-Subset-Browser-Request': sent });
  assert.deepEqual((await answer(secret)).body, { state: 'waiting' });
  assert.equal((await answer('wrong')).status, 404);
  await writeFile(join(at, 'confirm'), 'yes');
  let given;
  for (let count = 0; count < 100 && (given = await answer(secret)).body.state === 'waiting'; count++) await wait(50);
  assert.equal(given.body.state, 'yes');
  assert.deepEqual(JSON.parse((await readFile(join(at, 'asked'), 'utf8')).trim()), { name: 'Safari', number });
  assert.match(given.response.headers.get('set-cookie'), new RegExp(`^subset_usage_${server.port}=[\\w-]{43}; HttpOnly; SameSite=Strict; Path=/$`));
  assert.equal((await answer(secret)).status, 404);
  const session = { ...safari, Cookie: cookieOf(given.response), 'X-Subset-Session': given.body.session };
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 200);

  // The browser of the link is another one; it removes this one at once, and undo brings it back.
  await server.signIn();
  const list = (await json('/api/browsers')).body;
  assert.deepEqual([list.lasting, list.update, list.browsers.length], [false, false, 2]);
  assert.deepEqual(Object.keys(list.browsers[0]).sort(), ['addedAt', 'current', 'id', 'lastUsedAt', 'name']);
  const mine = list.browsers.find((item) => item.current);
  const theirs = list.browsers.find((item) => !item.current);
  assert.equal(theirs.name, 'Safari');
  assert.equal((await json(`/api/browsers/${mine.id}`, 'DELETE')).status, 400);
  assert.deepEqual((await json(`/api/browsers/${theirs.id}`, 'DELETE')).body, { removed: [theirs.id] });
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 401);
  assert.deepEqual((await json('/api/browsers/restore', 'POST', { ids: [theirs.id] })).body, { restored: [theirs.id] });
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 200);
  assert.deepEqual((await json('/api/browsers', 'DELETE', { confirmation: 'others' })).body, { removed: [theirs.id] });
  assert.equal((await json('/api/preferences', 'GET', undefined, server.base, session)).status, 401);
  assert.equal((await json('/api/preferences')).status, 200);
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
