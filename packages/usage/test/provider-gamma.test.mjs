import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUsageResult, createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry.gamma;
const now = Date.parse('2026-12-05T12:00:00Z');
const key = 'test-api-token';
const profile = { id: 'gamma-test', label: 'Gamma test', provider: 'gamma', credentials: { key: 'GAMMA_API_KEY' } };
const full = { workspaceId: 'test-workspace', userId: 'test-user', creditsRemaining: 120, planTier: 'pro' };
const read = (json, options) => readProvider(adapter, { me: { ok: true, json } }, options);
const statusOf = (account) => createUsageStatus([account], new Date(now));

function transport(reply, env = { GAMMA_API_KEY: key }) {
  const sent = [];
  const { context } = prepareRequests(adapter, profile, { env, now: () => now, fetch: async (url, init) => {
    sent.push({ url, ...init });
    return reply();
  } });
  return { sent, async read() { return buildAccount(adapter, profile, await adapter.read(profile, context), now); } };
}

test('Gamma reports the exact credit balance and a clean plan label without quota or money', async () => {
  const account = await read({ ...full, planTier: 'pro\n' + 'a'.repeat(80), expiresAt: '2027-01-01', spend: 40 });
  assert.equal(account.state, 'ok');
  assert.equal(account.plan, 'pro' + 'a'.repeat(77));
  assert.deepEqual(account.windows, []);
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.measures, [{ id: 'creditsRemaining', label: 'Credits remaining', type: 'credit', unit: 'credits',
    basis: 'provider-reported', amount: 120, expiresAt: null }]);
  assert.ok(isUsageStatus(statusOf(account)));
  assert.doesNotMatch(usageText(statusOf(account), new Date(now)), /USD|\$/);
});

test('Gamma with omitted or invalid credits says unknown and partial while keeping the plan', async () => {
  const previous = await read(full);
  for (const creditsRemaining of [undefined, null, '0', Infinity]) {
    const account = await read({ ...full, creditsRemaining }, { previous });
    assert.equal(account.state, 'partial');
    assert.equal(account.plan, 'pro');
    assert.deepEqual(account.missing, [{ measure: 'credit', reason: 'unknown' }]);
    assert.deepEqual(account.measures, []);
    const text = usageText(statusOf(account), new Date(now));
    assert.match(text, /credit: unknown/);
    assert.doesNotMatch(text, /\b0 credits/);
  }
});

test('Gamma with a missing plan keeps its credit and reports the missing entitlement', async () => {
  const account = await read({ ...full, planTier: undefined });
  assert.equal(account.state, 'partial');
  assert.equal(account.plan, null);
  assert.equal(account.measures[0].amount, 120);
  assert.deepEqual(account.missing, [{ measure: 'entitlement', reason: 'unknown' }]);
});

test('Gamma keeps real zero and negative credits and neither blocks the account', async () => {
  for (const amount of [0, -4]) {
    const account = await read({ ...full, creditsRemaining: amount, blocked: true });
    assert.equal(account.state, 'ok');
    assert.equal(account.measures[0].amount, amount);
  }
});

test('Gamma identity requires both workspace and user and stays out of the agent result', async () => {
  const same = await read({ ...full, creditsRemaining: 21 });
  const account = await read(full);
  assert.ok(account.identity);
  assert.equal(account.identity, same.identity);
  for (const field of ['workspaceId', 'userId']) {
    assert.notEqual((await read({ ...full, [field]: 'test-other' })).identity, account.identity);
    assert.equal((await read({ ...full, [field]: undefined })).identity, undefined);
  }
  assert.doesNotMatch(JSON.stringify(agentUsageResult(statusOf(account))), /test-workspace|test-user/);
});

test('Gamma setup passes only its declared GET and required variable through the request helper', async () => {
  assert.deepEqual(adapter.parseAccount(profile), profile);
  assert.equal(adapter.parseAccount({ ...profile, credentials: { key: 'MANUS_API_KEY' } }), null);
  assert.equal(adapter.parseAccount({ ...profile, scope: 'test-workspace' }), null);
  assert.equal(adapter.minIntervalMs, 15 * 60_000);
  assert.equal(adapter.info.credentials[0].alsoAllows, 'This key can also make documents and use credits.');
  const request = transport(() => Response.json(full));
  assert.equal((await request.read()).measures[0].amount, 120);
  assert.deepEqual(request.sent.map(({ url, method, headers, body, redirect, credentials }) =>
    ({ url, method, headers, body, redirect, credentials })), [
    { url: 'https://public-api.gamma.app/v1.0/me', method: 'GET', headers: { 'X-API-KEY': key },
      body: undefined, redirect: 'error', credentials: 'omit' },
  ]);
});

test('Gamma reports a missing variable without sending the request', async () => {
  const request = transport(() => Response.json(full), {});
  const account = await request.read();
  assert.equal(request.sent.length, 0);
  assert.equal(account.state, 'unauthorized');
  assert.equal(account.errors[0].kind, 'missing_key');
});

for (const [name, status, headers, kind, state, retryAfterMs] of [
  ['refused key', 401, {}, 'key_rejected', 'unauthorized', null],
  ['missing permission', 403, {}, 'no_permission', 'unauthorized', null],
  ['429 with Retry-After', 429, { 'Retry-After': '42' }, 'rate_limited', 'unavailable', 42_000],
  ['429 without Retry-After', 429, {}, 'rate_limited', 'unavailable', null],
  ['provider failure', 503, {}, 'provider_down', 'unavailable', null],
  ['payment error', 402, {}, 'bad_answer', 'unavailable', null],
]) {
  test(`Gamma forwards ${name} through the shared account reader`, async () => {
    const account = await transport(() => Response.json({ message: 'Private provider sentence' }, { status, headers })).read();
    assert.equal(account.state, state);
    assert.equal(account.errors[0].kind, kind);
    assert.equal(account.failures[0].retryAfterMs, retryAfterMs);
    assert.deepEqual(account.measures, []);
    assert.doesNotMatch(JSON.stringify(account), /Private provider sentence/);
    if (status === 401) assert.match(account.errors[0].message, /and restart Subset/);
  });
}

test('Gamma distinguishes a timeout and a wrong response shape', async (t) => {
  assert.equal((await read([])).errors[0].kind, 'bad_answer');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = transport(() => new Promise(() => {}));
  const pending = request.read();
  await Promise.resolve();
  t.mock.timers.tick(15_000);
  const account = await pending;
  assert.equal(account.errors[0].kind, 'timeout');
  assert.equal(account.state, 'unavailable');
});

test('Gamma excludes the key from accounts, errors and logs even if the provider echoes it', async (t) => {
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, method, (...args) => logs.push(args));
  for (const reply of [() => Response.json(full), () => Response.json({ ...full, planTier: key }),
    () => Response.json({ message: key }, { status: 401 }), () => { throw new Error(key); }]) {
    const account = await transport(reply).read();
    assert.ok(!JSON.stringify(account).includes(key));
  }
  assert.deepEqual(logs, []);
});

test('Gamma accounts send their own variables and contribute distinct shared cache fingerprints', async () => {
  const other = { ...profile, id: 'gamma-other', credentials: { key: 'WORK_GAMMA_API_KEY' } };
  const env = { GAMMA_API_KEY: key, WORK_GAMMA_API_KEY: 'test-work-api-token' };
  const prepare = (account) => prepareRequests(adapter, account, { env, now: () => now,
    fetch: async (_url, { headers }) => Response.json({ ...full, creditsRemaining: headers['X-API-KEY'] === key ? 120 : 35 }),
  });
  const [first, second] = [profile, other].map(prepare);
  assert.notEqual(adapter.sourceKey(profile), adapter.sourceKey(other));
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.notEqual(first.fingerprint, prepare({ ...other, id: profile.id }).fingerprint);
  const results = await Promise.all([[profile, first], [other, second]].map(async ([account, { context }]) =>
    buildAccount(adapter, account, await adapter.read(account, context), now)));
  assert.deepEqual(results.map(({ id, measures }) => [id, measures[0].amount]), [['gamma-test', 120], ['gamma-other', 35]]);
});
