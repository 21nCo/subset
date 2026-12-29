import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { emptyMeasureHistory, recordMeasureHistory } from '../dist/measure-history.js';
import { sumSpend } from '../dist/measures.js';
import { registry } from '../dist/providers/registry.js';
import { createReader, publicAccounts } from '../../usage-cli/src/reads.mjs';
import { readProvider } from './provider-reader.mjs';

const at = '2026-12-05T12:00:00Z';
const now = Date.parse(at);
const token = 'test-api-token';
const credit = { remaining_credit_minor: '12345', currency: 'USD', observed_at: '2026-12-05T11:45:00Z' };
const upcoming = { total: '5001', amountDue: '2345', periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z' };
const contract = { contract: { end_date: { year: 2027, month: 1, day: 31 } }, usageBucketValue: '9000', remainingCredit: '-175' };
const fixtures = { credit, spend: { upcoming }, contract };
const methods = {
  credit: 'depot.core.v1.CreditService/GetCreditBalance',
  spend: 'depot.core.v1.BillingService/GetSpendHistory',
  contract: 'depot.core.v1.BillingService/GetContractUsage',
};
const callIds = Object.keys(methods);
const callByUrl = new Map(callIds.map((id) => [`https://api.depot.dev/${methods[id]}`, id]));
const accountFor = (id = 'depot-test', org = 'DEPOT_ORG_TOKEN') =>
  ({ id, label: id, provider: 'depot', credentials: { org } });
const reply = (json, status = 200, headers) => Response.json(json, { status, headers });

async function read(overrides = {}, options) {
  const answers = Object.fromEntries(Object.entries({ ...fixtures, ...overrides }).map(([id, json]) => [id, { ok: true, json }]));
  const account = await readProvider(registry.depot, answers, { now, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
}

function host(responses = {}, { env = { DEPOT_ORG_TOKEN: token }, clock = () => now } = {}) {
  const sent = [];
  const reader = createReader({ env, now: clock, async fetch(url, init) {
    sent.push({ url, ...init });
    const id = callByUrl.get(url);
    const respond = responses[id];
    return respond ? respond(init) : reply(fixtures[id]);
  } });
  return { reader, sent };
}

test('full Depot answers give exactly the balance, period estimate, amount due and signed contract entitlement', async () => {
  const account = await read();
  const base = { unit: 'USD', basis: 'provider-reported' };
  const period = { periodStart: upcoming.periodStart, periodEnd: upcoming.periodEnd, note: 'estimate' };
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.windows, []);
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.measures, [
    { ...base, type: 'credit', id: 'balance', label: 'Credit balance', amount: 123.45, expiresAt: null, asOf: credit.observed_at },
    { ...base, ...period, type: 'spend', id: 'spend', label: 'Current period spend', amount: 50.01 },
    { ...base, ...period, type: 'spend', id: 'amount-due', label: 'Amount due after credit', amount: 23.45, partOf: 'spend' },
    { ...base, type: 'entitlement', id: 'contract', label: 'Yearly contract', included: 90, remaining: -1.75,
      renewsAt: null, endsOn: '2027-01-31' },
  ]);
});

test('contract credit stays outside balance and spend totals and its end is a whole day', async () => {
  const account = await read();
  const status = createUsageStatus([account], new Date(now));
  assert.deepEqual(account.measures.filter(({ type }) => type === 'credit').map(({ amount }) => amount), [123.45]);
  assert.equal(sumSpend([account]).total, 50.01);
  const history = recordMeasureHistory(emptyMeasureHistory(), status, { now });
  assert.deepEqual(Object.keys(history.series[account.id]).sort(), ['balance', 'spend']);
  const text = usageText(status, new Date(now));
  assert.match(text, /Yearly contract: .* ends on 2027-01-31 \(provider-reported\)/);
  assert.doesNotMatch(text, /owed|expires|2027-01-31T/);
});

test('an absent optional contract discards its old figure while credit and spend stay current', async () => {
  const previous = await read();
  const account = await read({ contract: {} }, { previous, now: now + 1_800_000 });
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'spend', 'amount-due']);
  assert.deepEqual(account.missing, [{ measure: 'entitlement', reason: 'plan_required' }]);
  assert.deepEqual(account.errors, []);
});

test('an absent upcoming bill and an absent contract produce missing measures', async () => {
  const account = await read({ spend: {}, contract: { remainingCredit: '9999' } });
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance']);
  assert.deepEqual(account.missing, [
    { measure: 'spend', reason: 'no_figure', note: 'no open bill yet' },
    { measure: 'entitlement', reason: 'plan_required' },
  ]);
});

test('present bill and contract messages turn only omitted amounts into zero, and a zero balance cannot block', async () => {
  const account = await read({
    credit: { ...credit, remaining_credit_minor: 0 },
    spend: { upcoming: { periodStart: upcoming.periodStart, periodEnd: upcoming.periodEnd } },
    contract: { contract: contract.contract },
  });
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.measures.slice(0, 3).map(({ amount }) => amount), [0, 0, 0]);
  assert.equal(account.measures[3].included, 0);
  assert.equal(account.measures[3].remaining, 0);
  const emptyMessages = await read({ spend: { upcoming: {} }, contract: { contract: {} } });
  assert.equal(emptyMessages.state, 'partial');
  assert.equal(emptyMessages.measures.find(({ id }) => id === 'spend').amount, 0);
  assert.equal(emptyMessages.measures.find(({ id }) => id === 'contract').remaining, 0);
});

test('large integer strings and protobuf JSON field names retain the reported value and day', async () => {
  const account = await read({
    credit: { remainingCreditMinor: '9876543210123', currency: 'USD', observedAt: credit.observed_at },
    spend: { upcoming: { ...upcoming, total: '9876543210123' } },
    contract: { contract: { endDate: '2027-01-31', usageBucketValue: '8765432109876', remainingCredit: '-8765432109876' } },
  });
  assert.equal(account.state, 'ok');
  assert.equal(account.measures[0].amount, 98765432101.23);
  assert.equal(account.measures[1].amount, 98765432101.23);
  assert.equal(account.measures[3].included, 87654321098.76);
  assert.equal(account.measures[3].remaining, -87654321098.76);
  assert.equal(account.measures[3].endsOn, '2027-01-31');
});

test('a present but malformed amount is unknown and other measures stay readable', async () => {
  for (const value of [null, '', '1.5', '1e3', '9007199254740993', -1]) {
    const account = await read({ spend: { upcoming: { ...upcoming, amountDue: value } } });
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'spend', 'contract']);
    assert.deepEqual(account.missing, [{ measure: 'spend', reason: 'unknown', note: 'amount due not reported' }]);
  }
  const account = await read({
    credit: { currency: 'USD', observed_at: credit.observed_at },
    spend: { upcoming: null },
    contract: { ...contract, remainingCredit: null },
  });
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.measures, []);
  assert.deepEqual(account.missing.map(({ measure, reason }) => [measure, reason]),
    [['credit', 'unknown'], ['spend', 'unknown'], ['entitlement', 'unknown']]);
});

test('foreign currency produces other_currency without a dollar figure', async () => {
  const account = await read({ credit: { ...credit, currency: 'EUR' } });
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.missing, [{ measure: 'credit', reason: 'other_currency' }]);
  assert.deepEqual(account.measures.map(({ id }) => id), ['spend', 'amount-due', 'contract']);
});

test('only the three declared read-only POSTs go through the request guard with the organization token', async () => {
  const { reader, sent } = host();
  const profile = registry.depot.parseAccount(accountFor());
  assert.ok(profile);
  assert.equal(registry.depot.parseAccount(accountFor('depot-test', 'GITHUB_TOKEN')), null);
  assert.equal(registry.depot.parseAccount({ ...profile, scope: 'org-id' }), null);
  assert.deepEqual(registry.depot.calls.map(({ id }) => id), callIds);
  assert.equal((await reader.read(profile)).state, 'ok');
  assert.deepEqual(sent.map(({ url }) => url), [...callByUrl.keys()]);
  for (const { method, body, headers, redirect, credentials } of sent) {
    assert.equal(method, 'POST');
    assert.equal(body, '{}');
    assert.equal(redirect, 'error');
    assert.equal(credentials, 'omit');
    assert.deepEqual(headers, { 'Connect-Protocol-Version': '1', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
  }
});

test('two Depot accounts with different variable names get separate cached results', async () => {
  const workToken = 'test-api-token-work';
  const homeToken = 'test-api-token-home';
  const { reader, sent } = host({ credit: ({ headers }) =>
    reply({ ...credit, remaining_credit_minor: headers.Authorization === `Bearer ${workToken}` ? '100' : '200' }) },
  { env: { WORK_DEPOT_TOKEN: workToken, HOME_DEPOT_TOKEN: homeToken } });
  const profiles = [accountFor('work', 'WORK_DEPOT_TOKEN'), accountFor('home', 'HOME_DEPOT_TOKEN')].map(registry.depot.parseAccount);
  const amounts = async () => (await Promise.all(profiles.map((profile) => reader.read(profile))))
    .map((account) => [account.id, account.measures[0].amount, account.staleAfterMs]);
  const expected = [['work', 1, 3_600_000], ['home', 2, 3_600_000]];
  assert.deepEqual(await amounts(), expected);
  assert.deepEqual(await amounts(), expected);
  assert.equal(sent.length, 6);
  assert.equal(registry.depot.minIntervalMs, 1_800_000);
});

test('an unset organization variable is missing_key and sends no requests', async () => {
  const { reader, sent } = host({}, { env: {} });
  const account = await reader.read(accountFor());
  assert.equal(account.state, 'unauthorized');
  assert.equal(account.errors[0].kind, 'missing_key');
  assert.deepEqual(account.measures, []);
  assert.deepEqual(sent, []);
});

test('a refused organization key maps to key_rejected and carries the restart message', async () => {
  const { reader } = host({ credit: () => reply({ code: 'unauthenticated' }, 400) });
  const account = await reader.read(accountFor());
  assert.equal(account.state, 'unauthorized');
  assert.equal(account.errors[0].kind, 'key_rejected');
  assert.match(account.errors[0].message, /and restart Subset/);
});

test('permission_denied on the required credit call reports no_permission', async () => {
  const { reader } = host({ credit: () => reply({ code: 'permission_denied' }, 400) });
  const account = await reader.read(accountFor());
  assert.equal(account.state, 'partial');
  assert.equal(account.errors[0].kind, 'no_permission');
});

test('a token refused for billing leaves credit current and spend and contract optionally missing', async () => {
  const denied = () => reply({ code: 'permission_denied' }, 403);
  const { reader } = host({ spend: denied, contract: denied });
  const account = await reader.read(accountFor());
  assert.equal(account.state, 'ok');
  assert.equal(account.nextReadAt, null);
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance']);
  assert.deepEqual(account.missing, ['spend', 'entitlement'].map((measure) =>
    ({ measure, reason: 'no_permission', optional: true })));
});

test('a failed_precondition without a yearly contract leaves credit and spend with no error', async () => {
  const { reader } = host({ contract: () => reply({ code: 'failed_precondition' }, 400) });
  const account = await reader.read(accountFor());
  assert.equal(account.state, 'ok');
  assert.equal(account.nextReadAt, null);
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'spend', 'amount-due']);
  assert.deepEqual(account.missing, [{ measure: 'entitlement', reason: 'plan_required' }]);
  assert.deepEqual(account.errors, []);
});

for (const [label, headers, wait] of [
  ['with Retry-After', { 'Retry-After': '120' }, 120_000],
  ['without Retry-After', undefined, 300_000],
]) {
  test(`Depot 429 ${label} preserves old spend and waits with fresh credit`, async () => {
    let reading = now;
    const { reader, sent } = host({
      credit: () => reading === now ? reply(credit) :
        reply({ ...credit, remaining_credit_minor: '32100', observed_at: new Date(reading).toISOString() }),
      spend: () => reading === now ? reply(fixtures.spend) : reply({ code: 'resource_exhausted' }, 429, headers),
    }, { clock: () => reading });
    const previous = await reader.read(accountFor());
    reading += 1_800_000;
    const account = await reader.read(accountFor());
    assert.equal(account.state, 'partial');
    assert.equal(account.errors[0].kind, 'rate_limited');
    assert.equal(account.observedAt, new Date(reading).toISOString());
    assert.equal(account.measures.find(({ id }) => id === 'balance').amount, 321);
    assert.equal(account.measures.find(({ id }) => id === 'spend').asOf, previous.observedAt);
    assert.equal(account.nextReadAt, new Date(reading + wait).toISOString());
    await reader.read(accountFor());
    assert.equal(sent.length, 6);
  });
}

test('a Depot 5xx is provider_down when no Connect code is present', async () => {
  const { reader } = host({ spend: () => reply({}, 503) });
  const account = await reader.read(accountFor());
  assert.equal(account.state, 'partial');
  assert.equal(account.errors[0].kind, 'provider_down');
  assert.equal(account.nextReadAt, new Date(now + 60_000).toISOString());
});

test('Connect codes take precedence over HTTP status, and unrecognized codes give bad_answer', async () => {
  for (const [code, status, kind] of [
    ['resource_exhausted', 400, 'rate_limited'], ['unavailable', 400, 'provider_down'], ['internal', 503, 'bad_answer'],
  ]) {
    const { reader } = host({ spend: () => reply({ code }, status) });
    assert.equal((await reader.read(accountFor())).errors[0].kind, kind);
  }
});

test('a Depot timeout goes through the request guard and keeps the other parts readable', { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  const { reader, sent } = host({ credit: () => {
    started.resolve();
    return new Promise(() => {});
  } });
  const pending = reader.read(accountFor());
  await started.promise;
  t.mock.timers.tick(15_000);
  const account = await pending;
  assert.equal(sent[0].signal.aborted, true);
  assert.equal(account.errors[0].kind, 'timeout');
  assert.deepEqual(account.measures.map(({ id }) => id), ['spend', 'amount-due', 'contract']);
});

test('a success response of the wrong shape gives bad_answer', async () => {
  const { reader } = host({ spend: () => reply([]) });
  const account = await reader.read(accountFor());
  assert.equal(account.errors[0].kind, 'bad_answer');
  assert.deepEqual(account.missing, [{ measure: 'spend', reason: 'failed' }]);
  assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'contract']);
});

test('Depot response text and transport exceptions cannot leak the token into results, errors or logs', async (t) => {
  const logs = [];
  for (const method of ['log', 'warn', 'error', 'info', 'debug']) t.mock.method(console, method, (...args) => logs.push(args));
  const { reader } = host({
    credit: () => reply({ ...credit, echo: token }),
    spend: () => { throw new Error(token); },
    contract: () => reply({ code: 'unauthenticated', message: token }, 401),
  });
  const account = await reader.read(accountFor());
  const status = createUsageStatus(publicAccounts([account]), new Date(now));
  assert.deepEqual(account.errors.map(({ kind }) => kind), ['bad_answer', 'provider_down', 'key_rejected']);
  assert.doesNotMatch(JSON.stringify(account), /test-api-token/);
  assert.doesNotMatch(usageText(status, new Date(now)), /test-api-token/);
  assert.deepEqual(logs, []);
});

test('a failed_precondition on optional spend leaves the other Depot figures current', async () => {
  const { reader } = host({ spend: () => reply({ code: 'failed_precondition' }, 400) });
  const account = await reader.read(accountFor());
  assert.equal(account.state, 'ok');
  assert.equal(account.nextReadAt, null);
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.missing, [{ measure: 'spend', reason: 'plan_required' }]);
});
