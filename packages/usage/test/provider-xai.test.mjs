import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { emptyMeasureHistory, recordMeasureHistory } from '../dist/measure-history.js';
import { sumSpend } from '../dist/measures.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { createReader, publicAccounts } from '../../usage-cli/src/reads.mjs';
import { readProvider } from './provider-reader.mjs';

const { xai } = registry;
const now = Date.parse('2026-12-05T12:00:00Z');
const profile = { id: 'test-account', label: 'Test team', provider: 'xai', scope: 'team-test',
  credentials: { management: 'XAI_MANAGEMENT_KEY' } };
const key = 'test-api-token';
const env = { XAI_MANAGEMENT_KEY: key };
const base = 'https://management-api.x.ai/v1/billing/teams/team-test/';
const paths = { balance: 'prepaid/balance', invoice: 'postpaid/invoice/preview', limits: 'postpaid/spending-limits' };
const invoice = { billingCycle: '2026-12', coreInvoice: { totalWithCorr: { val: '1837' }, prepaidCreditsUsed: { val: '425' } } };
const json = {
  balance: { total: { val: '-1000' } }, invoice,
  limits: { spendingLimits: { effectiveSl: { val: '5025' }, softSl: { val: '5000' }, effectiveHardSl: { val: '10000' } } },
};
const answer = (json) => ({ ok: true, json });
const full = { balance: answer(json.balance), invoice: answer(invoice), limits: answer(json.limits) };
const replies = new Map(Object.entries(paths).map(([id, path]) => [base + path, json[id]]));
const reply = (url) => Response.json(replies.get(url));

async function read(answers = {}, options = {}) {
  const account = await readProvider(xai, { ...full, ...answers }, { now, scope: profile.scope, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account], new Date(now))));
  return account;
}

test('a full xAI answer gives exactly four USD measures with the invoice month and no credit expiry', async () => {
  const account = await read();
  const common = { unit: 'USD', basis: 'provider-reported' };
  const period = { periodStart: '2026-12-01', periodEnd: '2027-01-01' };
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.windows, []);
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.measures, [
    { ...common, id: 'balance', type: 'credit', label: 'Prepaid credit', amount: 10, expiresAt: null },
    { ...common, ...period, id: 'invoice', type: 'spend', label: 'Invoice for December 2026', amount: 18.37 },
    { ...common, ...period, id: 'prepaid-credits-used', type: 'spend', label: 'Paid from prepaid credit', amount: 4.25, partOf: 'invoice' },
    { ...common, id: 'spending-limit', type: 'budget', label: 'Spending limit', limit: 50.25, used: null,
      remaining: null, period: 'month', resetsAt: null, covers: 'Team postpaid spend', atLimit: 'stops' },
  ]);
});

test('negative 1000 cents is USD 10.00 left and positive 250 cents is USD 2.50 owed', async () => {
  // The provider's signs are reversed: -(-1000 / 100) = 10, and -(250 / 100) = -2.50.
  for (const [val, amount, text] of [['-1000', 10, /Prepaid credit: USD 10\.00 \(/],
    ['250', -2.50, /Prepaid credit: USD 2\.50 owed \(/], ['0', 0, /Prepaid credit: USD 0\.00 \(/]]) {
    const account = await read({ balance: answer({ total: { val } }) });
    assert.equal(account.measures[0].amount, amount);
    assert.match(usageText(createUsageStatus([account], new Date(now)), new Date(now)), text);
  }
});

test('the invoice spans the supplied UTC month including leap day, independent of the read date', async () => {
  const account = await read({ invoice: answer({ ...invoice, billingCycle: { year: 2024, month: 2 } }) });
  for (const { periodStart, periodEnd } of account.measures.filter(({ type }) => type === 'spend')) {
    assert.equal(new Date(periodStart).toISOString(), '2024-02-01T00:00:00.000Z');
    assert.equal(new Date(Date.parse(periodEnd) - 1).toISOString(), '2024-02-29T23:59:59.999Z');
  }
  assert.equal(account.measures.find(({ id }) => id === 'invoice').label, 'Invoice for February 2024');
});

test('the prepaid part is excluded from the spend total and measure history', async () => {
  const account = await read();
  assert.equal(sumSpend([account]).total, 18.37);
  const history = recordMeasureHistory(emptyMeasureHistory(), createUsageStatus([account], new Date(now)), { now });
  const entries = history.series[account.id];
  assert.equal(entries.invoice.last.amount, 18.37);
  assert.equal(Object.hasOwn(entries, 'prepaid-credits-used'), false);
});

test('a missing prepaid field leaves the invoice, prepaid balance, and limit visible', async () => {
  const { billingCycle } = invoice;
  const { totalWithCorr } = invoice.coreInvoice;
  const account = await read({ invoice: answer({ billingCycle, coreInvoice: { totalWithCorr } }) });
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'invoice', 'spending-limit']);
  assert.deepEqual(account.missing, [{ measure: 'spend', reason: 'unknown', note: 'Prepaid credit used was not reported.' }]);
  assert.deepEqual(account.errors, []);
});

test('invalid cents and months leave figures unknown and never make the prepaid part a standalone spend', async () => {
  for (const val of ['', '1e3', '0x10', '250 cents', 250, null, '9007199254740992']) {
    const account = await read({ balance: answer({ total: { val } }) });
    assert.deepEqual(account.missing, [{ measure: 'credit', reason: 'unknown' }]);
    assert.equal(account.measures.some(({ type }) => type === 'credit'), false);
  }
  for (const data of [{ ...invoice, billingCycle: '2026-13' }, { ...invoice, coreInvoice: {} },
    { ...invoice, coreInvoice: { totalWithCorr: { val: '-5' } } }]) {
    const account = await read({ invoice: answer(data) });
    assert.deepEqual(account.missing, [{ measure: 'spend', reason: 'unknown' }]);
    assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'spending-limit']);
  }
});

test('only effectiveSl supplies the one monthly cap, with no usage, percentage, or blocked state', async () => {
  const account = await read({ balance: answer({ total: { val: '250' } }), limits: answer({ spendingLimits: { ...json.limits.spendingLimits, effectiveSl: { val: '0' } } }) });
  assert.equal(account.state, 'ok');
  const budgets = account.measures.filter(({ type }) => type === 'budget');
  assert.equal(budgets.length, 1);
  assert.deepEqual(budgets[0], { id: 'spending-limit', type: 'budget', label: 'Spending limit', basis: 'provider-reported',
    unit: 'USD', limit: 0, period: 'month', atLimit: 'stops', covers: 'Team postpaid spend', used: null, remaining: null, resetsAt: null });
  assert.doesNotMatch(usageText(createUsageStatus([account])), /%/);
  const absent = await read({ limits: answer({ spendingLimits: { softSl: { val: '5000' }, effectiveHardSl: { val: '10000' } } }) });
  assert.deepEqual(absent.missing, [{ measure: 'budget', reason: 'unknown' }]);
});

test('a missing xAI variable or required team ID fails before any request', async () => {
  let calls = 0;
  const options = { now: () => now, fetch: async (url) => { calls++; return reply(url); } };
  const missing = await createReader({ ...options, env: {} }).read(profile);
  assert.equal(missing.state, 'unauthorized');
  assert.equal(missing.errors[0].kind, 'missing_key');
  const unscoped = { ...profile, scope: undefined };
  assert.equal(xai.parseAccount(unscoped), null);
  const rejected = await createReader({ ...options, env }).read(unscoped);
  assert.equal(rejected.errors[0].kind, 'wrong_scope');
  assert.equal(calls, 0);
});

for (const [name, status, kind, waitMs, headers] of [
  ['refused key', 401, 'key_rejected', 600_000],
  ['key without permission', 403, 'no_permission', 60_000],
  ['429 with Retry-After', 429, 'rate_limited', 90_000, { 'Retry-After': '90' }],
  ['429 without Retry-After', 429, 'rate_limited', 300_000],
  ['provider 5xx', 503, 'provider_down', 60_000],
]) {
  test(`xAI reports ${name} through the shared reader and keeps the successful parts`, async () => {
    const { read } = createReader({ env, now: () => now, fetch: async (url) => url === base + paths.invoice
      ? Response.json({ message: 'provider message' }, { status, headers }) : reply(url) });
    const account = await read(profile);
    assert.equal(account.state, status === 401 ? 'unauthorized' : 'partial');
    assert.deepEqual(account.errors.map((error) => error.kind), [kind]);
    if (status === 401) assert.match(account.errors[0].message, /and restart Subset/);
    assert.equal(account.nextReadAt, new Date(now + waitMs).toISOString());
    assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'spending-limit']);
  });
}

test('an xAI timeout preserves its kind and marks only the failed call missing', async () => {
  const account = await read({ invoice: { ok: false, kind: 'timeout', status: null, retryAfterMs: null, code: null } });
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.errors.map(({ kind }) => kind), ['timeout']);
  assert.deepEqual(account.missing, [{ measure: 'spend', reason: 'failed' }]);
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'spending-limit']);
});

test('a wrong-shaped xAI invoice envelope reports bad_answer and leaves other calls intact', async () => {
  const account = await read({ invoice: answer([]) });
  assert.deepEqual(account.errors.map(({ kind }) => kind), ['bad_answer']);
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'spending-limit']);
});

test('only the three fixed xAI GETs use the scoped management Bearer key', async () => {
  const sent = [];
  const { context } = prepareRequests(xai, profile, { env, now: () => now, fetch: async (url, init) => {
    sent.push({ url, method: init.method, body: init.body, redirect: init.redirect,
      hasManagementKey: init.headers.Authorization === `Bearer ${key}` });
    return reply(url);
  } });
  assert.equal((await context.request('purchase')).kind, 'bad_answer');
  assert.equal((await context.request('limits', { query: { team: 'other' } })).kind, 'bad_answer');
  assert.deepEqual(sent, []);
  const result = await xai.read(profile, context);
  assert.deepEqual(result.parts.map(({ callId }) => callId), ['balance', 'invoice', 'limits']);
  assert.deepEqual(sent, Object.values(paths).map((path) =>
    ({ url: base + path, method: 'GET', body: undefined, redirect: 'error', hasManagementKey: true })));
});

test('two configured xAI variables give separate results through the shared 15-minute cache', async () => {
  let at = now;
  let calls = 0;
  const otherKey = 'test-api-token-other';
  const other = { ...profile, id: 'other-account', label: 'Other team', credentials: { management: 'OTHER_XAI_MANAGEMENT_KEY' } };
  assert.deepEqual(xai.parseAccount(other), other);
  assert.notEqual(xai.sourceKey(profile), xai.sourceKey(other));
  const { read } = createReader({ env: { ...env, OTHER_XAI_MANAGEMENT_KEY: otherKey }, now: () => at,
    fetch: async (url, { headers }) => {
      calls++;
      return url === base + paths.balance
        ? Response.json({ total: { val: headers.Authorization === `Bearer ${otherKey}` ? '-2000' : '-1000' } }) : reply(url);
    } });
  const pair = () => Promise.all([read(profile), read(other)]);
  for (const offset of [0, 899_999, 900_000]) {
    at = now + offset;
    const accounts = await pair();
    assert.deepEqual(accounts.map(({ id, measures }) => [id, measures[0].amount]), [['test-account', 10], ['other-account', 20]]);
    assert.equal(calls, offset < 900_000 ? 6 : 12);
  }
});

test('xAI response echoes and transport exceptions leave the key out of results, errors, and logs', async (t) => {
  const logs = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => logs.push(args));
  const { read } = createReader({ env, now: () => now, fetch: async (url) => {
    if (url === base + paths.balance) return Response.json({ total: { val: key } });
    if (url === base + paths.invoice) return Response.json({ message: key }, { status: 403 });
    throw new Error(key);
  } });
  const account = await read(profile);
  const status = createUsageStatus(publicAccounts([account]), new Date(now));
  assert.deepEqual(account.errors.map(({ kind }) => kind), ['bad_answer', 'no_permission', 'provider_down']);
  assert.equal(JSON.stringify([account, status, logs]).includes(key), false);
  assert.equal(usageText(status, new Date(now)).includes(key), false);
  assert.deepEqual(logs, []);
});
