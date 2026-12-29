import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry.instabox;
const now = Date.parse('2026-12-05T12:00:00Z');
const periodStart = '2026-12-01T00:00:00Z';
const periodEnd = '2027-01-01T00:00:00Z';
const ratedUntil = '2026-12-05T10:00:00Z';
const expiresAt = '2026-12-18T18:00:00Z';
const fullCost = { creditsUSD: 13.50, creditsExpireAt: expiresAt, costUSD: 17.25, periodStart, periodEnd, ratedUntil,
  allowanceUSD: 40, creditRemainingUSD: 28, remainingUSD: 25 };
const textOf = (account) => usageText(createUsageStatus([account]), new Date(now));
const valid = (account) => {
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
};
const read = async (cost = fullCost) => valid(await readProvider(adapter, { usage: { ok: true, json: { cost } } }, { now }));

function prepare(fetch, { id = 'instabox-account', variable = 'INSTABOX_USAGE_KEY', env = { [variable]: 'test-api-token' } } = {}) {
  const profile = adapter.parseAccount({ id, label: 'Instabox account', provider: 'instabox', credentials: { key: variable } });
  assert.ok(profile);
  const { context, fingerprint, invalid } = prepareRequests(adapter, profile, { fetch, env, now: () => now });
  return { fingerprint, invalid, async read() {
    return valid(buildAccount(adapter, profile, await adapter.read(profile, context), now));
  } };
}

test('Instabox reads exactly the credit, rated spend, allowance and remaining budget in USD', async () => {
  const account = await read();
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.windows, []);
  assert.deepEqual(account.measures, [
    { id: 'credit', type: 'credit', label: 'Credits', unit: 'USD', basis: 'provider-reported', amount: 13.5, expiresAt, expiryCovers: 'earliest' },
    { id: 'spend', type: 'spend', label: 'Spend', unit: 'USD', basis: 'provider-reported', amount: 17.25, periodStart, periodEnd, asOf: ratedUntil },
    { id: 'plan', type: 'entitlement', label: 'Included usage', unit: 'USD', basis: 'provider-reported', included: 40, remaining: 28, renewsAt: null },
    { id: 'budget', type: 'budget', label: 'Budget', unit: 'USD', basis: 'provider-reported', limit: null, used: null,
      remaining: 25, period: 'unknown', resetsAt: null, covers: 'Organization', atLimit: 'stops' },
  ]);
  assert.equal(account.spendDays, undefined);
});

test('Instabox keeps the other measures when an allowance field is absent or spend data is malformed', async () => {
  const { allowanceUSD, ...withoutAllowance } = fullCost;
  const noPlan = await read(withoutAllowance);
  assert.equal(noPlan.state, 'partial');
  assert.deepEqual(noPlan.measures.map(({ type }) => type), ['credit', 'spend', 'budget']);
  assert.deepEqual(noPlan.missing, [{ measure: 'entitlement', reason: 'unknown' }]);

  const noSpend = await read({ ...fullCost, costUSD: '17.25' });
  assert.equal(noSpend.state, 'partial');
  assert.deepEqual(noSpend.measures.map(({ type }) => type), ['credit', 'entitlement', 'budget']);
  assert.deepEqual(noSpend.missing, [{ measure: 'spend', reason: 'unknown' }]);
});

test('Instabox remainingUSD alone gives a remaining-only budget without a limit, used amount or percentage', async () => {
  const account = await read({ remainingUSD: 25 });
  assert.equal(account.state, 'partial');
  assert.equal(account.measures.length, 1);
  const [budget] = account.measures;
  assert.deepEqual([budget.type, budget.remaining, budget.limit, budget.used], ['budget', 25, null, null]);
  assert.match(textOf(account), /Budget: USD 25 remaining/);
  assert.doesNotMatch(textOf(account), /%|limit USD|USD \d+(?:\.\d+)? used/);
});

test('Instabox zero remainingUSD means no limit without spendLimit, while null and absent are unknown', async () => {
  const { remainingUSD, ...withoutRemaining } = fullCost;
  const zero = await read({ ...withoutRemaining, remainingUSD: 0 });
  assert.equal(zero.state, 'ok');
  assert.ok(!zero.measures.some(({ type }) => type === 'budget'));
  assert.deepEqual(zero.missing, [{ measure: 'budget', reason: 'no_figure', note: 'no limit set' }]);
  assert.match(textOf(zero), /no limit set/);

  for (const cost of [withoutRemaining, { ...withoutRemaining, remainingUSD: null }, { ...withoutRemaining, remainingUSD: '0' }]) {
    const unknown = await read(cost);
    assert.equal(unknown.state, 'partial');
    assert.deepEqual(unknown.measures, zero.measures);
    assert.deepEqual(unknown.missing, [{ measure: 'budget', reason: 'unknown' }]);
    assert.doesNotMatch(textOf(unknown), /no limit set/);
  }
});

test('Instabox blocks on a present spendLimit, preserves all readable measures and drops the provider message', async () => {
  const normal = await read();
  const spendLimit = { message: 'provider message', limitUSD: 500 };
  for (const marker of [spendLimit, null]) {
    const blocked = await read({ ...fullCost, spendLimit: marker });
    assert.equal(blocked.state, 'blocked');
    assert.deepEqual(blocked.measures, normal.measures);
    assert.doesNotMatch(JSON.stringify(blocked), /provider message/);
  }
  const exhausted = await read({ ...fullCost, creditsUSD: 0, creditRemainingUSD: 0, remainingUSD: 0 });
  assert.equal(exhausted.state, 'ok');
  assert.equal(exhausted.measures[0].amount, 0);
  const stopped = await read({ ...fullCost, remainingUSD: 0, spendLimit });
  assert.equal(stopped.state, 'blocked');
  assert.deepEqual(stopped.measures, normal.measures.slice(0, 3));
  assert.doesNotMatch(textOf(stopped), /no limit set/);
});

test('Instabox expiry describes the earliest credits and makes no all-credits claim', async () => {
  const account = await read();
  assert.equal(account.measures[0].expiryCovers, 'earliest');
  assert.equal(account.measures[0].expiresAt, expiresAt);
  assert.match(textOf(account), /earliest (?:expiry|credits expire on) 2026-12-18/);
  assert.doesNotMatch(textOf(account), /all credits expire on/i);

  for (const creditsExpireAt of [null, undefined]) {
    const undated = await read({ ...fullCost, creditsExpireAt });
    assert.equal(undated.measures[0].amount, fullCost.creditsUSD);
    assert.equal(undated.measures[0].expiresAt, null);
    assert.equal(undated.measures[0].expiryCovers, undefined);
  }
});

test('Instabox only sends the declared GET with a bare X-API-Key', async () => {
  const calls = [];
  assert.equal(adapter.minIntervalMs, 10 * 60_000);
  assert.deepEqual(adapter.calls.map(({ id }) => id), ['usage']);
  const prepared = prepare(async (url, { method, headers, body }) => {
    calls.push({ url, method, headers, body });
    return Response.json({ cost: fullCost });
  });
  assert.equal(prepared.invalid, null);
  assert.equal((await prepared.read()).state, 'ok');
  assert.deepEqual(calls, [{ url: 'https://api.instabox.sh/v1/usage', method: 'GET', headers: { 'X-API-Key': 'test-api-token' }, body: undefined }]);
});

test('Instabox accounts with different variables return separate credits and use separate shared cache fingerprints', async () => {
  const env = { INSTABOX_A_KEY: 'test-api-token-a', INSTABOX_B_KEY: 'test-api-token-b' };
  const fetch = async (_url, { headers }) => Response.json({ cost: { ...fullCost,
    creditsUSD: headers['X-API-Key'] === env.INSTABOX_A_KEY ? 2 : 7 } });
  const first = prepare(fetch, { id: 'instabox-first', variable: 'INSTABOX_A_KEY', env });
  const second = prepare(fetch, { id: 'instabox-second', variable: 'INSTABOX_B_KEY', env });
  const switched = prepare(fetch, { id: 'instabox-first', variable: 'INSTABOX_B_KEY', env });
  assert.equal(new Set([first.fingerprint, second.fingerprint, switched.fingerprint]).size, 3);
  const results = await Promise.all([first.read(), second.read(), switched.read()]);
  assert.deepEqual(results.map(({ id, measures }) => [id, measures[0].amount]), [['instabox-first', 2], ['instabox-second', 7], ['instabox-first', 7]]);
  assert.doesNotMatch(JSON.stringify(results), /test-api-token/);
});

test('Instabox preserves missing-key, refusal, permission, server and wrong-shape error kinds', async () => {
  let sent = 0;
  const unset = prepare(async () => { sent++; return Response.json({ cost: fullCost }); }, { env: {} });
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
    assert.equal(account.errors[0].kind, kind);
  }
});

test('Instabox forwards 429 with and without a Retry-After and reports the request timeout', async (t) => {
  for (const [headers, delay] of [[{ 'Retry-After': '90' }, 90_000], [{}, null]]) {
    const account = await prepare(async () => Response.json({}, { status: 429, headers })).read();
    assert.equal(account.state, 'unavailable');
    assert.equal(account.errors[0].kind, 'rate_limited');
    assert.equal(account.failures[0].retryAfterMs, delay);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal;
  const pending = prepare(async (_url, init) => {
    signal = init.signal;
    return new Promise(() => {});
  }).read();
  await Promise.resolve();
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(15_000);
  const account = await pending;
  assert.equal(account.state, 'unavailable');
  assert.equal(account.errors[0].kind, 'timeout');
  assert.equal(signal.aborted, true);
});

test('Instabox never exposes the key in results, error text or logs', async (t) => {
  const logs = [];
  for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, (...args) => logs.push(args));
  const key = 'test-api-token';
  for (const reply of [() => Response.json({ message: key }, { status: 403 }),
    () => Response.json({ cost: { ...fullCost, spendLimit: { message: key } } }), () => { throw new Error(key); }]) {
    const account = await prepare(async () => reply()).read();
    assert.doesNotMatch(JSON.stringify(account), /test-api-token/);
    assert.doesNotMatch(textOf(account), /test-api-token/);
  }
  assert.deepEqual(logs, []);
});
