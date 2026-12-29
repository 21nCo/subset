import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { emptyMeasureHistory, recordMeasureHistory } from '../dist/measure-history.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry.manus;
const now = Date.parse('2026-12-05T12:00:00Z');
const periodEnd = '2027-01-01T12:30:00.000Z';
const nextRefresh = '2026-12-06T09:45:10.000Z';
const seconds = (time) => String(Date.parse(time) / 1000);
const key = 'test-api-token';
const profile = { id: 'manus-test', label: 'Manus test', provider: 'manus', credentials: { key: 'MANUS_API_KEY' } };
const full = { total_credits: 91, free_credits: 55, periodic_credits: 20, addon_credits: 5, event_credits: 3, refresh_credits: 2,
  pro_monthly_credits: 100, current_period_end: seconds(periodEnd), max_refresh_credits: 8, next_refresh_time: seconds(nextRefresh) };
const read = (json) => readProvider(adapter, { credits: { ok: true, json } }, { now });
const statusOf = (account) => createUsageStatus([account], new Date(now));

function transport(reply, env = { MANUS_API_KEY: key }) {
  const sent = [];
  const { context } = prepareRequests(adapter, profile, { env, now: () => now, fetch: async (url, init) => {
    sent.push({ url, ...init });
    return reply();
  } });
  return { sent, async read() { return buildAccount(adapter, profile, await adapter.read(profile, context), now); } };
}

test('Manus reports its total, five named parts, monthly credits and next refresh without money', async () => {
  const account = await read({ ...full, spend: 40, expires_at: periodEnd });
  const credit = { type: 'credit', unit: 'credits', basis: 'provider-reported', expiresAt: null };
  const entitlement = { type: 'entitlement', unit: 'credits', basis: 'provider-reported', remaining: null };
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.windows, []);
  assert.deepEqual(account.measures, [
    { ...credit, id: 'total_credits', label: 'Total credits', amount: 91 },
    { ...credit, id: 'free_credits', label: 'Free credits', amount: 55, partOf: 'total_credits' },
    { ...credit, id: 'periodic_credits', label: 'Periodic credits', amount: 20, partOf: 'total_credits' },
    { ...credit, id: 'addon_credits', label: 'Add-on credits', amount: 5, partOf: 'total_credits' },
    { ...credit, id: 'event_credits', label: 'Event credits', amount: 3, partOf: 'total_credits' },
    { ...credit, id: 'refresh_credits', label: 'Refresh credits', amount: 2, partOf: 'total_credits' },
    { ...entitlement, id: 'pro_monthly_credits', label: 'Monthly Pro credits', included: 100,
      renewsAt: null, note: `Current period ends ${periodEnd.slice(0, 10)}` },
    { ...entitlement, id: 'max_refresh_credits', label: 'Refresh credit limit', included: 8, renewsAt: nextRefresh },
  ]);
  assert.ok(isUsageStatus(statusOf(account)));
  assert.doesNotMatch(usageText(statusOf(account), new Date(now)), /USD|\$/);
});

test('Manus balance and history count only the reported total even when its parts differ', async () => {
  const account = await read(full);
  const standalone = account.measures.filter(({ type, partOf }) => type === 'credit' && !partOf);
  assert.deepEqual(standalone.map(({ id, amount }) => [id, amount]), [['total_credits', 91]]);
  const history = recordMeasureHistory(emptyMeasureHistory(), statusOf(account), { now });
  const series = history.series[account.id];
  assert.deepEqual(Object.keys(series), ['total_credits']);
  assert.equal(series.total_credits.days[0].amount, 91);
});

test('Manus with a missing total does not list the parts on their own or add them up', async () => {
  const account = await read({ ...full, total_credits: undefined });
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.missing, [{ measure: 'credit', reason: 'unknown' }]);
  assert.deepEqual(account.measures.map(({ id }) => id), ['pro_monthly_credits', 'max_refresh_credits']);
});

test('Manus marks each omitted optional amount unknown and keeps all other measures', async () => {
  const complete = await read(full);
  for (const { id, label, type } of complete.measures.slice(1)) {
    const account = await read({ ...full, [id]: undefined });
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.missing, [{ measure: type, reason: 'unknown', note: `${label} unknown` }]);
    assert.deepEqual(account.measures, complete.measures.filter((measure) => measure.id !== id));
  }
});

test('Manus treats text zero as no date without losing either credit figure', async () => {
  const account = await read({ ...full, current_period_end: '0', next_refresh_time: '0' });
  const [monthly, refresh] = account.measures.filter(({ type }) => type === 'entitlement');
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.missing, []);
  assert.equal(monthly.included, 100);
  assert.equal(monthly.note, undefined);
  assert.equal(monthly.renewsAt, null);
  assert.equal(refresh.included, 8);
  assert.equal(refresh.renewsAt, null);
  assert.doesNotMatch(JSON.stringify(account), /1970-01-01/);
});

test('Manus keeps readable amounts and reports a missing or invalid timestamp as unknown', async () => {
  for (const value of [undefined, 0, 1_800_000_000, '1.5', '1e9', '-1', '1800000000000', '9999999999999999999']) {
    const account = await read({ ...full, current_period_end: value, next_refresh_time: value });
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.missing, [
      { measure: 'entitlement', reason: 'unknown', note: 'Current period end unknown' },
      { measure: 'entitlement', reason: 'unknown', note: 'Next refresh time unknown' },
    ]);
    const [monthly, refresh] = account.measures.filter(({ type }) => type === 'entitlement');
    assert.deepEqual([monthly.included, monthly.note, refresh.included, refresh.renewsAt], [100, undefined, 8, null]);
    assert.ok(isUsageStatus(statusOf(account)));
  }
});

test('Manus keeps real zero and negative credits without reporting blocked or expiring credit', async () => {
  for (const amount of [0, -1]) {
    const account = await read({ ...full, total_credits: amount, free_credits: 0, blocked: true });
    assert.equal(account.state, 'ok');
    assert.deepEqual(account.measures.slice(0, 2).map((measure) => [measure.amount, measure.expiresAt]), [[amount, null], [0, null]]);
  }
});

test('Manus setup passes only its declared GET and required variable through the request helper', async () => {
  assert.deepEqual(adapter.parseAccount(profile), profile);
  assert.equal(adapter.parseAccount({ ...profile, credentials: { key: 'GAMMA_API_KEY' } }), null);
  assert.equal(adapter.parseAccount({ ...profile, scope: 'test-workspace' }), null);
  assert.equal(adapter.minIntervalMs, 5 * 60_000);
  assert.equal(adapter.info.credentials[0].alsoAllows, 'This key has full access to the account.');
  const request = transport(() => Response.json(full));
  assert.equal((await request.read()).measures[0].amount, 91);
  assert.deepEqual(request.sent.map(({ url, method, headers, body, redirect, credentials }) =>
    ({ url, method, headers, body, redirect, credentials })), [
    { url: 'https://api.manus.ai/v2/usage.availableCredits', method: 'GET', headers: { 'x-manus-api-key': key },
      body: undefined, redirect: 'error', credentials: 'omit' },
  ]);
});

test('Manus reports a missing variable without sending the request', async () => {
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
  test(`Manus forwards ${name} through the shared account reader`, async () => {
    const account = await transport(() => Response.json({ message: 'Private provider sentence' }, { status, headers })).read();
    assert.equal(account.state, state);
    assert.equal(account.errors[0].kind, kind);
    assert.equal(account.failures[0].retryAfterMs, retryAfterMs);
    assert.deepEqual(account.measures, []);
    assert.doesNotMatch(JSON.stringify(account), /Private provider sentence/);
    if (status === 401) assert.match(account.errors[0].message, /and restart Subset/);
  });
}

test('Manus distinguishes a timeout and a wrong response shape', async (t) => {
  assert.equal((await read(null)).errors[0].kind, 'bad_answer');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = transport(() => new Promise(() => {}));
  const pending = request.read();
  await Promise.resolve();
  t.mock.timers.tick(15_000);
  const account = await pending;
  assert.equal(account.errors[0].kind, 'timeout');
  assert.equal(account.state, 'unavailable');
});

test('Manus excludes the key from accounts, errors and logs even if the provider echoes it', async (t) => {
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, method, (...args) => logs.push(args));
  for (const reply of [() => Response.json(full), () => Response.json({ ...full, message: key }),
    () => Response.json({ message: key }, { status: 401 }), () => { throw new Error(key); }]) {
    const account = await transport(reply).read();
    assert.ok(!JSON.stringify(account).includes(key));
  }
  assert.deepEqual(logs, []);
});

test('Manus accounts send their own variables and contribute distinct shared cache fingerprints', async () => {
  const other = { ...profile, id: 'manus-other', credentials: { key: 'WORK_MANUS_API_KEY' } };
  const env = { MANUS_API_KEY: key, WORK_MANUS_API_KEY: 'test-work-api-token' };
  const prepare = (account) => prepareRequests(adapter, account, { env, now: () => now,
    fetch: async (_url, { headers }) => Response.json({ ...full, total_credits: headers['x-manus-api-key'] === key ? 91 : 14 }),
  });
  const [first, second] = [profile, other].map(prepare);
  assert.notEqual(adapter.sourceKey(profile), adapter.sourceKey(other));
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.notEqual(first.fingerprint, prepare({ ...other, id: profile.id }).fingerprint);
  const results = await Promise.all([[profile, first], [other, second]].map(async ([account, { context }]) =>
    buildAccount(adapter, account, await adapter.read(account, context), now)));
  assert.deepEqual(results.map(({ id, measures }) => [id, measures[0].amount]), [['manus-test', 91], ['manus-other', 14]]);
});
