import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { sumSpend } from '../dist/measures.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry.digitalocean;
const now = Date.parse('2026-12-05T12:00:00Z');
const generatedAt = '2026-12-05T11:49:00Z';
const expiresAt = '2026-12-22T00:00:00Z';
const variable = 'DIGITALOCEAN_BILLING_TOKEN';
const token = 'test-api-token';
const answer = (json) => ({ ok: true, json });
const balance = { month_to_date_usage: '83.27', month_to_date_balance: '9.25', generated_at: generatedAt };
const wallets = { account_prepaid_balance: '16.50', trial_credit: { balance: '9.15', expires_at: expiresAt },
  wallets: [{ id: 'promotional', balance: '4.40' }, { id: 'adjustment', balance: '-0.50' }] };
const alerts = { spend_alerts: [{ id: 'whole-account', scope: { type: 'account' }, threshold_amount: '80.00' }] };
const paths = ['/v2/customers/my/balance', '/v2/billing/my/wallets', '/v2/billing/my/spend_alerts'];
const replies = new Map(paths.map((path, index) => [path, [balance, wallets, alerts][index]]));

const read = async (answers = {}, options = {}) => {
  const account = await readProvider(adapter, { balance: answer(balance), wallets: answer(wallets), alerts: answer(alerts), ...answers },
    { now, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
};

function requestRead(fetch, { id = 'test-account', credential = variable, env = { [variable]: token } } = {}) {
  const profile = { id, label: id, provider: 'digitalocean', credentials: { token: credential } };
  const { context, fingerprint } = prepareRequests(adapter, profile, { env, fetch, now: () => now });
  const read = async (previous) => buildAccount(adapter, profile, await adapter.read(profile, context), now, previous);
  return { fingerprint, read };
}

test('DigitalOcean reads exactly month-to-date spend, the reported credits and account alerts', async () => {
  const account = await read();
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.errors, []);
  const base = { unit: 'USD', basis: 'provider-reported' };
  const credit = { ...base, type: 'credit', expiresAt: null };
  assert.deepEqual(account.measures, [
    { ...base, id: 'spend', type: 'spend', label: 'Month-to-date spend', amount: 83.27,
      asOf: generatedAt, periodStart: null, periodEnd: null },
    { ...credit, id: 'prepaid', label: 'Prepaid balance', amount: 16.5 },
    { ...credit, id: 'trial', label: 'Trial credit', amount: 9.15, expiresAt, expiryCovers: 'earliest' },
    { ...credit, id: 'wallet:id:promotional', label: 'Wallet balance', amount: 4.4 },
    { ...credit, id: 'wallet:id:adjustment', label: 'Wallet balance', amount: -0.5 },
    { ...base, id: 'alert:id:whole-account', type: 'budget', label: 'Account spend alert', limit: 80,
      used: null, remaining: null, period: 'unknown', resetsAt: null, covers: 'Account', atLimit: 'message', note: 'alerts only' },
  ]);
});

test('DigitalOcean month-to-date spend stays out of the top summary because its period is unknown', async () => {
  const account = await read();
  assert.deepEqual(sumSpend([account]), { total: 0, leftOut: [{ accountId: account.id, reason: 'unknown_period' }] });
  assert.equal(account.spendDays, undefined);
});

test('DigitalOcean leaves missing trial credit unknown and preserves other readings', async () => {
  const account = await read({ wallets: answer({ account_prepaid_balance: 0, wallets: [{ balance: -0.5 }] }) });
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.measures.map(({ id }) => id), ['spend', 'prepaid', 'wallet:row:0', 'alert:id:whole-account']);
  assert.deepEqual(account.missing, [{ measure: 'credit', reason: 'unknown', note: 'trial credit not reported' }]);
  assert.deepEqual(account.errors, []);
});

test('DigitalOcean drops model access key alerts and never treats an account alert as blocked', async () => {
  const modelAlert = { id: 'model', scope: { type: 'model_access_key' }, threshold_amount: '1.25' };
  const noScope = { id: 'unclassified', threshold_amount: '2.50' };
  const mixed = await read({ alerts: answer({ spend_alerts: [modelAlert, noScope, ...alerts.spend_alerts] }) });
  assert.equal(mixed.state, 'partial');
  assert.deepEqual(mixed.missing, [{ measure: 'budget', reason: 'unknown' }]);
  assert.deepEqual(mixed.measures.filter(({ type }) => type === 'budget').map(({ limit }) => limit), [80]);
  const modelOnly = await read({ alerts: answer({ spend_alerts: [modelAlert] }) });
  assert.equal(modelOnly.state, 'ok');
  assert.ok(!modelOnly.measures.some(({ type }) => type === 'budget'));
  assert.deepEqual(modelOnly.missing, [{ measure: 'budget', reason: 'none_set' }]);
  assert.equal((await read()).state, 'ok');
});

test('DigitalOcean uses three fixed billing GETs, the billing token, and the 15-minute interval', async () => {
  const sent = [];
  const account = await requestRead(async (url, init) => {
    sent.push([url, init.method, init.headers, init.body]);
    return Response.json(replies.get(new URL(url).pathname));
  }).read();
  assert.equal(account.state, 'ok');
  assert.equal(adapter.minIntervalMs, 15 * 60_000);
  assert.deepEqual(sent, paths.map((path) => [`https://api.digitalocean.com${path}`, 'GET', { Authorization: `Bearer ${token}` }, undefined]));
});

test('DigitalOcean account variables produce distinct readings and shared cache fingerprints', async () => {
  const otherVariable = 'DIGITALOCEAN_OTHER_TOKEN';
  const otherToken = 'test-other-token';
  const env = { [variable]: token, [otherVariable]: otherToken };
  const fetch = async (url, { headers }) => {
    const first = headers.Authorization === `Bearer ${token}`;
    assert.equal(headers.Authorization, `Bearer ${first ? token : otherToken}`);
    const path = new URL(url).pathname;
    const json = path === paths[0] ? { ...balance, month_to_date_usage: first ? '22.00' : '37.00' } : replies.get(path);
    return Response.json(json);
  };
  const first = requestRead(fetch, { id: 'first', env });
  const second = requestRead(fetch, { id: 'second', credential: otherVariable, env });
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.notEqual(first.fingerprint, requestRead(fetch, { id: 'first', credential: otherVariable, env }).fingerprint);
  assert.deepEqual((await Promise.all([first.read(), second.read()])).map(({ id, measures }) => [id, measures[0].amount]),
    [['first', 22], ['second', 37]]);
});

test('DigitalOcean carries missing key, refused key, denied billing access, 5xx and wrong shape to the account', async () => {
  let sent = 0;
  const absent = await requestRead(async () => { sent++; return Response.json({}); }, { env: {} }).read();
  assert.equal(sent, 0);
  assert.deepEqual(absent.errors.map(({ kind }) => kind), Array(3).fill('missing_key'));
  assert.equal(absent.state, 'unauthorized');
  for (const [status, kind, state] of [[401, 'key_rejected', 'unauthorized'], [403, 'no_permission', 'unauthorized'],
    [503, 'provider_down', 'unavailable'], [200, 'bad_answer', 'unavailable']]) {
    const account = await requestRead(async () => Response.json([], { status })).read();
    assert.equal(account.state, state);
    assert.deepEqual(account.errors.map((item) => item.kind), Array(3).fill(kind));
  }
});

test('DigitalOcean forwards Retry-After and ratelimit-reset from every declared call and keeps other readings', async () => {
  const previous = await read();
  const reset = String(now / 1000 + 75);
  for (const path of paths) {
    for (const [headers, delay] of [[{ 'Retry-After': '120', 'ratelimit-reset': reset }, 120_000],
      [{ 'ratelimit-reset': reset }, 75_000], [{}, null]]) {
      const account = await requestRead(async (url) => {
        const pathname = new URL(url).pathname;
        return pathname === path ? Response.json({}, { status: 429, headers }) : Response.json(replies.get(pathname));
      }).read(previous);
      assert.equal(account.state, 'partial');
      assert.equal(account.measures.length, previous.measures.length);
      assert.deepEqual(account.errors.map(({ kind }) => kind), ['rate_limited']);
      assert.deepEqual(account.failures.map(({ retryAfterMs }) => retryAfterMs), [delay]);
    }
  }
});

test('DigitalOcean exposes the shared request timeout and keeps the other calls readable', { timeout: 2_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let walletSent;
  const started = new Promise((resolve) => { walletSent = resolve; });
  const pending = requestRead(async (url, { signal }) => {
    const path = new URL(url).pathname;
    if (path === paths[1]) {
      walletSent(signal);
      return new Promise(() => {});
    }
    return Response.json(replies.get(path));
  }).read();
  const signal = await started;
  t.mock.timers.tick(15_000);
  const account = await pending;
  assert.equal(signal.aborted, true);
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.errors.map(({ kind }) => kind), ['timeout']);
  assert.deepEqual(account.measures.map(({ type }) => type), ['spend', 'budget']);
});

test('DigitalOcean keeps an echoed or thrown key out of account results, text and logs', async (t) => {
  const logs = [];
  for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, (...args) => logs.push(args));
  const account = await requestRead(async (url) => {
    if (new URL(url).pathname === paths[0]) return Response.json({ ...balance, echoed: token });
    throw Error(token);
  }).read();
  assert.deepEqual(account.errors.map(({ kind }) => kind), ['bad_answer', 'provider_down', 'provider_down']);
  const status = createUsageStatus([account]);
  assert.doesNotMatch(JSON.stringify(account), /test-api-token/);
  assert.doesNotMatch(usageText(status), /test-api-token/);
  assert.deepEqual(logs, []);
});

test('DigitalOcean reports zero trial credit when there is no active credit or expiry', async () => {
  const account = await read({ wallets: answer({ ...wallets, trial_credit: { balance: '0.00' } }) });
  assert.equal(account.state, 'ok');
  const trial = account.measures.find(({ id }) => id === 'trial');
  assert.equal(trial.amount, 0);
  assert.equal(trial.expiresAt, null);
});
