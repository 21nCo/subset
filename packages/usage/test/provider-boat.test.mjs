import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { emptyMeasureHistory, recordMeasureHistory } from '../dist/measure-history.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry.boat;
const now = Date.parse('2026-12-05T12:00:00Z');
const periodStart = '2026-12-01T00:00:00Z';
const periodEnd = '2027-01-01T00:00:00Z';
const limits = {
  wallet: { balanceDollars: 10.35 }, canStart: true, sandboxPlanDollars: 199,
  planIncluded: { vmHours: 100, vmHoursRemaining: 40, periodEnd },
  starts: { minute: 0, hour: 0, day: 0 },
};
const spending = { dollars: 80, since: periodStart, until: periodEnd };
const answer = (json) => ({ ok: true, json });
const refused = (kind, status = null, code = null) => ({ ok: false, kind, status, code, retryAfterMs: null });
const textOf = (account) => usageText(createUsageStatus([account]), new Date(now));
const read = async (answers = {}, options) => {
  const account = await readProvider(adapter, { limits: answer(limits), spend: answer(spending), ...answers }, { now, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
};

function prepare(fetch, { id = 'boat-account', variable = 'BOAT_USAGE_KEY', scope, previous, env = { [variable]: 'test-api-token' } } = {}) {
  const profile = adapter.parseAccount({ id, label: 'Boat account', provider: 'boat', credentials: { key: variable }, scope });
  assert.ok(profile);
  const { context, fingerprint, invalid } = prepareRequests(adapter, profile, { fetch, env, now: () => now });
  return { fingerprint, invalid, async read() {
    const account = buildAccount(adapter, profile, await adapter.read(profile, context), now, previous);
    assert.ok(isUsageStatus(createUsageStatus([account])));
    return account;
  } };
}

test('boat reads exactly the wallet, included machine hours and list-price spend for the reported period', async () => {
  const account = await read();
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.windows, []);
  assert.deepEqual(account.measures, [
    { id: 'credit', type: 'credit', label: 'Wallet', unit: 'USD', basis: 'provider-reported', amount: 10.35, expiresAt: null },
    { id: 'plan', type: 'entitlement', label: 'Machine hours', unit: 'hours', basis: 'provider-reported',
      included: 100, remaining: 40, renewsAt: periodEnd },
    { id: 'spend', type: 'spend', label: 'Spend', unit: 'USD', basis: 'provider-reported', amount: 80,
      periodStart, periodEnd, note: 'machine time at list price' },
  ]);
  assert.match(textOf(account), /100 hours included/);
  assert.doesNotMatch(textOf(account), /199|starts/);
});

test('boat reports missing plan data or spend fields as unknown and keeps the other measures', async () => {
  const { planIncluded, ...withoutPlan } = limits;
  const noPlan = await read({ limits: answer(withoutPlan) });
  assert.equal(noPlan.state, 'partial');
  assert.deepEqual(noPlan.measures.map(({ type }) => type), ['credit', 'spend']);
  assert.deepEqual(noPlan.missing, [{ measure: 'entitlement', reason: 'unknown' }]);

  const noSpend = await read({ spend: answer({ dollars: 50, since: periodEnd, until: periodStart }) });
  assert.equal(noSpend.state, 'partial');
  assert.deepEqual(noSpend.measures.map(({ type }) => type), ['credit', 'entitlement']);
  assert.deepEqual(noSpend.missing, [{ measure: 'spend', reason: 'unknown' }]);
});

test('boat distinguishes a zero wallet from a null wallet, absent wallet and null balance', async () => {
  const zero = await read({ limits: answer({ ...limits, wallet: { balanceDollars: 0 } }) });
  assert.equal(zero.state, 'ok');
  assert.equal(zero.measures[0].amount, 0);

  const unlimited = await read({ limits: answer({ ...limits, wallet: null }) });
  assert.equal(unlimited.state, 'ok');
  assert.deepEqual(unlimited.missing, [{ measure: 'credit', reason: 'no_figure', note: 'unlimited account, no wallet' }]);
  assert.ok(!unlimited.measures.some(({ type }) => type === 'credit'));
  assert.match(textOf(unlimited), /unlimited account, no wallet/);
  assert.doesNotMatch(textOf(unlimited), /Wallet:|USD 0/);

  const { wallet, ...withoutWallet } = limits;
  for (const data of [withoutWallet, { ...limits, wallet: {} }, { ...limits, wallet: { balanceDollars: null } },
    { ...limits, wallet: { balanceDollars: String(wallet.balanceDollars) } }]) {
    const account = await read({ limits: answer(data) });
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.missing, [{ measure: 'credit', reason: 'unknown' }]);
    assert.deepEqual(account.measures.map(({ type }) => type), ['entitlement', 'spend']);
  }
});

test('boat shows a wallet of minus 3.20 as owed and blocks only when canStart is false', async () => {
  const wallet = { balanceDollars: -3.20 };
  const allowed = await read({ limits: answer({ ...limits, wallet }) });
  assert.equal(allowed.state, 'ok');
  assert.match(textOf(allowed), /Wallet: USD 3\.20 owed/);

  for (const canStart of [false, 'false', undefined]) {
    const account = await read({ limits: answer({ ...limits, wallet, canStart, blockedReason: 'provider reason' }) });
    assert.equal(account.state, canStart === false ? 'blocked' : 'ok');
    assert.deepEqual(account.measures, allowed.measures);
    assert.doesNotMatch(JSON.stringify(account), /provider reason/);
  }
});

test('boat organization members keep the wallet current after an owner_only spend denial', async () => {
  const scope = 'team_studio';
  const previous = await read({}, { scope });
  const fetch = async (url) => new URL(url).pathname.endsWith('/limits') ? Response.json(limits)
    : Response.json({ code: 'owner_only', message: 'provider reason' }, { status: 403 });
  const next = await prepare(fetch, { id: previous.id, scope, previous }).read();
  assert.equal(next.state, 'ok');
  assert.deepEqual(next.measures, previous.measures.slice(0, 2));
  assert.deepEqual(next.missing, [{ measure: 'spend', reason: 'no_permission', optional: true }]);
  assert.deepEqual(next.errors, []);
  assert.deepEqual(next.failures, []);
  assert.doesNotMatch(JSON.stringify(next), /provider reason/);

  const required = await read({ spend: refused('no_permission', 403, 'other') }, { scope });
  assert.equal(required.state, 'partial');
  assert.equal(required.errors[0].kind, 'no_permission');
});

test('boat uses only its declared GETs, with org on both and personal when omitted', async () => {
  assert.equal(adapter.minIntervalMs, 5 * 60_000);
  assert.deepEqual(adapter.calls.map(({ id }) => id), ['limits', 'spend']);
  for (const scope of [undefined, 'personal', 'team_a-b_c']) {
    const calls = [];
    const profile = prepare(async (url, { method, headers, body }) => {
      calls.push({ url, method, headers, body });
      return Response.json(new URL(url).pathname.endsWith('/limits') ? limits : spending);
    }, { scope });
    assert.equal(profile.invalid, null);
    assert.equal((await profile.read()).state, 'ok');
    assert.deepEqual(calls, ['limits', 'spend'].map((name) => ({
      url: `https://boat.dev/api/v1/${name}?org=${scope ?? 'personal'}`, method: 'GET',
      headers: { Authorization: 'Bearer test-api-token' }, body: undefined,
    })));
  }
  assert.equal(adapter.parseAccount({ id: 'boat', label: 'Boat', provider: 'boat', credentials: { key: 'BOAT_USAGE_KEY' }, scope: 'Studio' }), null);
});

test('boat accounts with different variables return separate wallets and use separate shared cache fingerprints', async () => {
  const env = { BOAT_A_KEY: 'test-api-token-a', BOAT_B_KEY: 'test-api-token-b' };
  const fetch = async (url, { headers }) => Response.json(new URL(url).pathname.endsWith('/limits')
    ? { ...limits, wallet: { balanceDollars: headers.Authorization === `Bearer ${env.BOAT_A_KEY}` ? 3 : 9 } } : spending);
  const first = prepare(fetch, { id: 'boat-first', variable: 'BOAT_A_KEY', env });
  const second = prepare(fetch, { id: 'boat-second', variable: 'BOAT_B_KEY', env });
  const switched = prepare(fetch, { id: 'boat-first', variable: 'BOAT_B_KEY', env });
  assert.equal(new Set([first.fingerprint, second.fingerprint, switched.fingerprint]).size, 3);
  const results = await Promise.all([first.read(), second.read(), switched.read()]);
  assert.deepEqual(results.map(({ id, measures }) => [id, measures[0].amount]), [['boat-first', 3], ['boat-second', 9], ['boat-first', 9]]);
  assert.doesNotMatch(JSON.stringify(results), /test-api-token/);
});

test('boat preserves missing-key, refusal, permission, server, timeout and wrong-shape error kinds', async () => {
  let sent = 0;
  const unset = prepare(async () => { sent++; return Response.json(limits); }, { env: {} });
  assert.equal(unset.invalid, 'missing_key');
  const unauthorized = await unset.read();
  assert.equal(unauthorized.state, 'unauthorized');
  assert.equal(unauthorized.errors[0].kind, 'missing_key');
  assert.equal(sent, 0);

  for (const [status, kind, state] of [
    [401, 'key_rejected', 'unauthorized'], [403, 'no_permission', 'unauthorized'], [502, 'provider_down', 'unavailable'],
    [200, 'bad_answer', 'unavailable'],
  ]) {
    const account = await prepare(async () => Response.json([], { status })).read();
    assert.equal(account.state, state);
    assert.deepEqual(account.errors.map((error) => error.kind), [kind, kind]);
  }
  const timedOut = await read({ limits: refused('timeout'), spend: refused('timeout') });
  assert.equal(timedOut.state, 'unavailable');
  assert.equal(timedOut.errors[0].kind, 'timeout');
});

test('boat forwards both kinds of 429 wait hints and keeps fresh wallet and old spend', async () => {
  const previous = await read();
  for (const [headers, delay] of [[{ 'Retry-After': '90' }, 90_000], [{}, null]]) {
    const next = await prepare(async (url) => new URL(url).pathname.endsWith('/limits')
      ? Response.json(limits) : Response.json({}, { status: 429, headers })).read();
    assert.equal(next.state, 'partial');
    assert.equal(next.errors[0].kind, 'rate_limited');
    assert.equal(next.failures[0].retryAfterMs, delay);
    assert.equal(next.measures[0].amount, limits.wallet.balanceDollars);
  }
  const failure = { ...refused('rate_limited', 429), retryAfterMs: 90_000 };
  const next = await read({ limits: answer({ ...limits, wallet: { balanceDollars: 2 } }), spend: failure }, { now: now + 300_000, previous });
  assert.equal(next.measures[0].amount, 2);
  assert.equal(next.measures[2].asOf, previous.observedAt);
});

test('boat never exposes the key in results, error text or logs', async (t) => {
  const logs = [];
  for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, (...args) => logs.push(args));
  const key = 'test-api-token';
  for (const reply of [() => Response.json({ message: key }, { status: 403 }),
    () => Response.json({ blockedReason: key }), () => { throw new Error(key); }]) {
    const account = await prepare(async () => reply()).read();
    assert.doesNotMatch(JSON.stringify(account), /test-api-token/);
    assert.doesNotMatch(textOf(account), /test-api-token/);
  }
  assert.deepEqual(logs, []);
});

test('boat supplies no spendDays and shared history calculates the change in period totals in UTC', async () => {
  const first = await read();
  const next = await read({ spend: answer({ ...spending, dollars: 83 }) }, { now: now + 86_400_000 });
  assert.equal(first.spendDays, undefined);
  assert.equal(next.spendDays, undefined);
  let history = emptyMeasureHistory();
  for (const account of [first, next]) {
    history = recordMeasureHistory(history, createUsageStatus([account]), { now: Date.parse(account.observedAt) });
  }
  assert.equal(history.series[first.id].spend.timeZone, 'UTC');
  assert.deepEqual(history.series[first.id].spend.days, [{ date: '2026-12-06', amount: 3, basis: 'calculated' }]);
});

test('boat distinguishes a null plan from included hours without a period end', async () => {
  const none = await read({ limits: answer({ ...limits, planIncluded: null }) });
  assert.equal(none.state, 'ok');
  assert.deepEqual(none.missing, [{ measure: 'entitlement', reason: 'no_figure' }]);
  const hours = await read({ limits: answer({ ...limits, planIncluded: { ...limits.planIncluded, periodEnd: null } }) });
  assert.equal(hours.state, 'ok');
  assert.equal(hours.measures.find(({ id }) => id === 'plan').remaining, 40);
  assert.equal(hours.measures.find(({ id }) => id === 'plan').renewsAt, null);
});
