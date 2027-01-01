import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runnerImport } from 'vite';
import { dashboardAccounts } from './fixtures/dashboard-accounts.mjs';

const { module: { httpClient, sessionKeyName } } = await runnerImport(
  fileURLToPath(new URL('../src/dashboard/client.ts', import.meta.url)), { configFile: false });
const data = dashboardAccounts(undefined, { omitted: 2 });

function browser(t) {
  const storage = new Map();
  const location = { hash: '#session=test-nonce', pathname: '/usage', search: '?local' };
  for (const [key, value] of Object.entries({
    location, history: { replaceState(_state, _title, path) { assert.equal(path, '/usage?local'); location.hash = ''; } },
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
  }
  return storage;
}

test('nonce is removed before the exchange and each local request reads the current session', async (t) => {
  const storage = browser(t);
  const calls = [];
  const answers = { status: data.status, profiles: data.profiles, history: data.history, 'measure-history': data.measures,
    variables: data.variables, preferences: data.preferences, 'stored-logins': data.logins, 'connections/active': { connection: null } };
  const client = httpClient(async (url, { method, headers, cache, body, redirect }) => {
    assert.equal(location.hash, '');
    assert.equal(cache, 'no-store');
    assert.equal(redirect, 'error');
    assert.equal(headers['X-Subset-Request'], '1');
    assert.equal(headers['X-Subset-Session'], storage.get(sessionKeyName) ?? '');
    if (body) assert.equal(headers['Content-Type'], 'application/json');
    if (url === '/api/session') {
      assert.deepEqual(JSON.parse(body), { nonce: 'test-nonce' });
      assert.equal(method, 'POST');
      return Response.json({ session: 'test-session' });
    }
    assert.match(url, /^\/api\//);
    const path = url.slice(5);
    calls.push([method + ' ' + path, body && JSON.parse(body)]);
    return Response.json(method === 'GET' ? answers[path] ?? {} : { id: 'example' });
  });
  const api = client.local;
  assert.ok(await api.startSession());
  assert.equal(await api.startSession(), false);
  assert.equal(storage.get(sessionKeyName), 'test-session');
  assert.equal((await client.status()).leftOut, 2);
  storage.set(sessionKeyName, 'test-new-session');
  assert.deepEqual(await client.history(), data.history);
  assert.deepEqual(await client.measureHistory(), data.measures);
  assert.deepEqual(await api.profiles(), data.profiles.profiles);
  assert.deepEqual(await api.variables(), data.variables);
  assert.deepEqual(await api.storedLogins(), data.logins);
  assert.deepEqual(await api.preferences(), data.preferences);
  assert.equal(await api.activeLogin(), null);
  calls.length = 0;
  const addition = { provider: 'cursor', credentials: { key: 'CURSOR_TEAM_KEY' }, scope: 'user_example' };
  await api.check(addition);
  await api.add(addition);
  await api.patch('a', { pinned: true, label: 'Work' });
  await api.collector('a', true);
  await api.collector('a', false);
  await api.reset('a', 'test-request');
  await api.remove('a');
  await api.quickAdd('current');
  await api.quickAdd('claude-default');
  await api.clearHistory();
  await api.setPreferences(false);
  await api.startLogin('Work');
  await api.login('example');
  await api.cancelLogin('example');
  assert.deepEqual(calls, [
    ['POST profiles/check', addition], ['POST profiles', addition], ['PATCH profiles/a', { pinned: true, label: 'Work' }],
    ['POST profiles/a/collector', undefined], ['DELETE profiles/a/collector', undefined],
    ['POST profiles/a/reset', { idempotencyKey: 'test-request' }], ['DELETE profiles/a', { confirmation: 'a' }],
    ['POST profiles/current', undefined], ['POST profiles/claude-default', undefined], ['DELETE history', undefined],
    ['PUT preferences', { localCredentials: false }], ['POST connections', { label: 'Work' }],
    ['GET connections/example', undefined], ['POST connections/example/cancel', undefined],
  ]);
});

test('invalid names and IDs stop before transport, and malformed frames and missing sessions fail closed', async (t) => {
  browser(t);
  let calls = 0;
  const client = httpClient(async () => { calls++; return Response.json({}); });
  for (const body of [
    { provider: 'openrouter', credentials: { key: 'test-api-token' } },
    { provider: 'vercel-ai-gateway', credentials: { gateway: 'AI_GATEWAY_API_KEY', team: 'OTHER_KEY' } },
    { provider: 'vercel', credentials: { team: 'VERCEL_TOKEN' }, scope: 'team_example/other' },
    { provider: 'xai', credentials: { management: 'XAI_KEY' } },
    { provider: 'unknown' },
  ]) {
    await assert.rejects(client.local.add(body), /variable name and ID/);
    await assert.rejects(client.local.check(body), /variable name and ID/);
  }
  assert.equal(calls, 0);
  await assert.rejects(client.status(), /Status response is invalid/);
  await assert.rejects(client.history(), /Invalid quota history/);
  await assert.rejects(client.measureHistory(), /Invalid measure history/);
  const refused = (body) => httpClient(async () => new Response(body, { status: 401 })).status();
  for (const command of ['subset usage', 'subset-usage']) await assert.rejects(refused(JSON.stringify({ command })),
    { message: `This page has no dashboard session. Run "${command}" again to open the dashboard in your default browser.` });
  for (const body of [null, 'null', '{}', ...[1, '', 'subset-usage; ls', '<b>subset-usage</b>', 'rm -rf'].map((command) => JSON.stringify({ command }))])
    await assert.rejects(refused(body), { message: 'This page has no dashboard session. Start Usage again to reopen the dashboard.' });
});

test('the exchange stops with its caller, and the address stays without the link', async (t) => {
  const storage = browser(t);
  const controller = new AbortController();
  const signals = [];
  const silent = httpClient((_url, { signal }) => {
    signals.push(signal);
    return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new TypeError('Failed to fetch'))); });
  }).local;
  const opening = silent.startSession(controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  assert.equal(await opening, true);
  assert.deepEqual(signals, [controller.signal]);
  assert.equal(location.hash, '');

  for (const send of [() => Promise.reject(new TypeError('Failed to fetch')), async () => Response.json({ error: 'This link was already used.' }, { status: 401 })]) {
    location.hash = '#session=test-nonce';
    assert.equal(await httpClient(send).local.startSession(), true);
    assert.equal(location.hash, '');
  }
  assert.equal(storage.size, 0);
});

test('a call that its caller cancelled does not say that Usage has stopped', async (t) => {
  browser(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'navigator', previous); else delete globalThis.navigator; });
  // The page goes on after a failed exchange without a word, so the lock listens to how it ended.
  const causes = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (_name, _options, run) => run().catch((cause) => { causes.push(cause); throw cause; }) } } });
  const refused = httpClient(() => Promise.reject(new TypeError('Failed to fetch'))).local;
  await refused.startSession(AbortSignal.abort(new DOMException('The page went on.', 'AbortError')));
  assert.deepEqual(causes.map(({ name, message }) => ({ name, message })), [{ name: 'AbortError', message: 'The page went on.' }]);
  const request = { id: 'one', number: '0412', secret: 'test-secret', state: 'waiting' };
  await assert.rejects(refused.browserAnswer(request), { code: 'stopped', message: /^Subset Usage isn’t running/ });
});
