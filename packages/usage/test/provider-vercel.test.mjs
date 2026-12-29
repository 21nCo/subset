import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus } from '../dist/index.js';
import { emptyMeasureHistory, isMeasureHistory, recordMeasureHistory } from '../dist/measure-history.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry.vercel;
const scope = 'team_A';
const now = Date.parse('2026-12-05T07:59:59Z');
const row = { BillingPeriodStart: '2026-12-01T08:00:00Z', BillingPeriodEnd: '2027-01-01T08:00:00Z',
  ChargePeriodStart: '2026-12-02T08:00:00Z', BillingCurrency: 'USD', BilledCost: '0.10' };
const earlier = { BillingPeriodStart: '2026-11-01T07:00:00Z', BillingPeriodEnd: row.BillingPeriodStart,
  ChargePeriodStart: '2026-11-30T08:00:00Z', BilledCost: 5, BillingCurrency: 'USD' };
const complete = { ok: true, json: null };
const line = JSON.stringify(row) + '\n';

async function read(charges, options = {}) {
  const account = await readProvider(adapter, { charges }, { scope, now, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
}

const rows = (...values) => ({ onLine }) => {
  for (const value of values) onLine(value);
  return complete;
};

function prepare(fetch, team = 'VERCEL_TOKEN', id = 'test-account') {
  const account = adapter.parseAccount({ provider: 'vercel', id, label: 'Test account', credentials: { team }, scope });
  assert.ok(account);
  const env = { VERCEL_TOKEN: 'test-team-token', WORK_VERCEL_TOKEN: 'test-work-token' };
  const { context, fingerprint } = prepareRequests(adapter, account, { env, fetch, now: () => now });
  return { account, fingerprint, context, read: async () =>
    buildAccount(adapter, account, await adapter.read(account, context), now) };
}

function noSpend(account, kind) {
  assert.equal(account.state, 'unavailable');
  assert.equal(account.errors[0].kind, kind);
  assert.deepEqual(account.measures, []);
  assert.equal(account.spendDays, undefined);
}

test('hosting sends only the team token and requests 62 whole Los Angeles days every six hours', async () => {
  const sent = [];
  const { read } = prepare(async (url, init) => {
    sent.push([url, init.method, init.headers]);
    return new Response(line);
  });
  assert.equal((await read()).state, 'ok');
  assert.deepEqual(sent, [['https://api.vercel.com/v1/billing/charges?teamId=team_A&from=2026-10-03T07%3A00%3A00.000Z&to=2026-12-04T08%3A00%3A00.000Z',
    'GET', { Authorization: 'Bearer test-team-token' }]]);
  assert.equal(adapter.minIntervalMs, 6 * 60 * 60_000);
});

test('Billed names the latest period and last reported Pacific day even when periods arrive out of order', async () => {
  const account = await read(rows({ ...earlier, BillingCurrency: 'EUR' }, row, earlier,
    { ...row, ChargePeriodStart: '2026-12-02T07:59:59Z', BilledCost: 1.25 },
    { ...row, BilledCost: 0.2 }));
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.missing, ['credit', 'budget'].map((measure) => ({ measure, reason: 'not_offered' })));
  assert.deepEqual(account.measures, [{ type: 'spend', id: 'spend', label: 'Billed', unit: 'USD', amount: 1.55,
    basis: 'provider-reported', periodStart: row.BillingPeriodStart, periodEnd: row.BillingPeriodEnd,
    note: 'through 2026-12-02 Los Angeles time' }]);
  assert.deepEqual(account.spendDays, [['2026-12-01', 1.25], ['2026-12-02', 0.3]].map(([date, amount]) =>
    ({ measureId: 'spend', date, amount, currency: 'USD', timeZone: 'America/Los_Angeles', basis: 'reported' })));
  const history = recordMeasureHistory(emptyMeasureHistory(), createUsageStatus([account]), {
    now, spendDays: { [account.id]: account.spendDays },
  });
  assert.deepEqual(history.series[account.id].spend.days, account.spendDays.map(({ date, amount, basis }) => ({ date, amount, basis })));
});

test('the previous period stays labeled at rollover and an out-of-range start never supplies a partial period', async () => {
  const account = await read(rows(earlier), { now: Date.parse(row.BillingPeriodStart) });
  assert.equal(account.measures[0].periodStart, earlier.BillingPeriodStart);
  assert.equal(account.measures[0].periodEnd, earlier.BillingPeriodEnd);
  assert.equal(account.measures[0].amount, 5);
  const old = await read(rows({ ...earlier, BillingPeriodStart: '2026-10-02' }));
  assert.deepEqual(old.measures, []);
  assert.deepEqual(old.missing.at(-1), { measure: 'spend', reason: 'unknown' });
});

test('spendDays follows both offsets across the 25-hour Los Angeles day', async () => {
  const account = await read(rows(...['2026-11-01T07:00:00Z', '2026-11-02T07:59:59Z', '2026-11-02T08:00:00Z']
    .map((ChargePeriodStart) => ({ ...earlier, ChargePeriodStart }))));
  assert.deepEqual(account.spendDays.map(({ date, amount }) => [date, amount]), [['2026-11-01', 10], ['2026-11-02', 5]]);
});

test('thousands of sub-cent charges are added on receipt without rounding or holding row references', async () => {
  const account = await read(({ onLine }) => {
    const charge = { ...row };
    for (let i = 0; i < 10000; i++) {
      charge.BilledCost = i % 2 ? '0.00000123' : 1e-8;
      onLine(charge);
    }
    charge.BilledCost = 'unreadable';
    return complete;
  });
  assert.equal(account.measures[0].amount, 0.0062);
  assert.equal(account.spendDays[0].amount, 0.0062);
});

test('the charges request streams JSON lines before the last chunk and handles split characters and CRLF', async () => {
  const chunk = new TextEncoder().encode((JSON.stringify({ ...row, name: 'café' }) + '\r\n').repeat(2000));
  const split = chunk.indexOf(0xc3) + 1;
  const chunks = [chunk.slice(0, split), chunk.slice(split), chunk, chunk];
  let count = 0;
  let beforeEnd = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (chunks.length) controller.enqueue(chunks.shift());
      else { beforeEnd = count; controller.close(); }
    },
  }, { highWaterMark: 0 });
  const { context } = prepare(async () => new Response(body));
  const account = await read(({ query, onLine }) => context.request('charges', {
    query, onLine(value) { count++; onLine(value); },
  }));
  assert.equal(account.measures[0].amount, 600);
  assert.equal(count, 6000);
  assert.ok(beforeEnd > 0);
});

test('16 MiB is allowed, but oversized charges by byte count or declared length never produce a smaller sum', async () => {
  const limit = 16 * 1024 * 1024;
  assert.equal(adapter.calls[0].maxBytes, limit);
  const full = line + JSON.stringify(row).padEnd(limit - line.length - 1) + '\n';
  assert.equal((await prepare(async () => new Response(full)).read()).measures[0].amount, 0.2);
  for (const reply of [() => new Response(full + ' '),
    () => new Response(line, { headers: { 'Content-Length': String(limit + 1) } })]) {
    const account = await prepare(async () => reply()).read();
    noSpend(account, 'bad_answer');
    assert.equal(account.errors[0].message, 'too many charges to add up');
  }
});

test('broken JSON, cut lines, an unparseable charge or a contradictory period invalidate the full sum', async () => {
  for (const tail of ['bad\n', '{"BilledCost":', '[]', '{}', ...[
    { BilledCost: ' ' }, { BilledCost: '1e999' }, { BillingCurrency: null }, { ChargePeriodStart: '2026-02-30' },
    { BillingPeriodEnd: '2027-02-01' },
  ].map((change) => JSON.stringify({ ...row, ...change }))]) {
    const account = await prepare(async () => new Response(line + tail)).read();
    noSpend(account, 'bad_answer');
    assert.notEqual(account.errors[0].message, 'too many charges to add up');
  }
});

test('a transport failure, timeout or late bad answer discards every provisional day', async () => {
  for (const kind of ['provider_down', 'timeout', 'bad_answer']) {
    const account = await read(({ onLine }) => {
      onLine(row);
      return { ok: false, kind, status: null, retryAfterMs: null, code: null };
    });
    noSpend(account, kind);
  }
  const body = new ReadableStream({
    pull(controller) {
      if (this.sent) return controller.error(Error('interrupted'));
      controller.enqueue(new TextEncoder().encode(line));
      this.sent = true;
    },
  });
  noSpend(await prepare(async () => new Response(body)).read(), 'provider_down');
});

test('partial HTTP responses and a short body ending on a valid row are errors', async () => {
  for (const init of [{ status: 206 }, { headers: { 'Content-Length': String(line.length + 10) } }]) {
    noSpend(await prepare(async () => new Response(line, init)).read(), 'bad_answer');
  }
});

test('foreign-only and mixed currency periods supply neither dollars nor daily history', async () => {
  const foreign = { ...row, BillingCurrency: 'EUR' };
  for (const input of [[foreign], [row, foreign], [foreign, row]]) {
    const account = await read(rows(...input));
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.measures, []);
    assert.equal(account.spendDays, undefined);
    assert.deepEqual(account.missing.at(-1), { measure: 'spend', reason: 'other_currency' });
  }
});

test('a complete empty response means no charges yet, while a reported zero is billed zero', async () => {
  const account = await prepare(async () => new Response('')).read();
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.missing.at(-1), { measure: 'spend', reason: 'no_figure', note: 'no charges yet' });
  assert.deepEqual(account.measures, []);
  assert.equal(account.spendDays, undefined);
  assert.equal((await read(rows({ ...row, BilledCost: 0 }))).measures[0].amount, 0);
});

test('two hosting accounts have separate team variables, cache fingerprints and bills', async () => {
  const reply = async (_, init) => new Response(JSON.stringify({ ...row,
    BilledCost: init.headers.Authorization === 'Bearer test-team-token' ? 5 : 8 }));
  const a = prepare(reply);
  const b = prepare(reply, 'WORK_VERCEL_TOKEN', 'second');
  assert.notEqual(adapter.sourceKey(a.account), adapter.sourceKey(b.account));
  assert.notEqual(a.fingerprint, b.fingerprint);
  assert.deepEqual((await Promise.all([a.read(), b.read()])).map((r) => [r.id, r.measures[0].amount]),
    [['test-account', 5], ['second', 8]]);
});

test('missing hosting variable or team ID makes no request', async () => {
  for (const [options, kind] of [[{ credentials: {} }, 'missing_key'], [{ scope: undefined }, 'wrong_scope']]) {
    const account = await readProvider(adapter, {}, { scope, ...options });
    assert.equal(account.errors[0].kind, kind);
  }
});

test('hosting 403 rejects the key, 401 rejects the team and neither error nor logs leak the token', async (t) => {
  const logs = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => logs.push(args));
  for (const [status, kind, message] of [
    [403, 'key_rejected', 'Vercel refused this token: it is wrong, expired or not allowed to read this'],
    [401, 'wrong_scope', 'the team ID is missing or was not accepted'],
  ]) {
    const account = await prepare(async () => new Response('private error test-team-token', { status })).read();
    assert.equal(account.errors[0].kind, kind);
    assert.equal(account.failures[0].message, message);
    assert.equal(account.state, status === 403 ? 'unauthorized' : 'unavailable');
    assert.doesNotMatch(JSON.stringify(account), /test-team-token|private error/);
  }
  const echo = await prepare(async () => new Response(line + JSON.stringify({ ...row, name: 'test-team-token' }))).read();
  noSpend(echo, 'bad_answer');
  assert.doesNotMatch(JSON.stringify(echo), /test-team-token/);
  assert.deepEqual(logs, []);
});

test('hosting passes 429 waits, reset seconds, 503 Retry-After and other server failures to the scheduler', async () => {
  const reset = String(now / 1000 + 40);
  for (const [status, headers, wait] of [
    [429, {}, null], [429, { 'X-RateLimit-Reset': reset }, 40000],
    [429, { 'Retry-After': '12', 'X-RateLimit-Reset': reset }, 12000],
    [503, { 'Retry-After': '300' }, 300000], [502, {}, null],
  ]) {
    const account = await prepare(async () => new Response('', { status, headers })).read();
    noSpend(account, status === 429 ? 'rate_limited' : 'provider_down');
    assert.equal(account.failures[0].retryAfterMs, wait);
  }
});

test('a credit day reduces the total and is absent from the nonnegative daily series', async () => {
  const account = await read(rows(row, { ...row, ChargePeriodStart: '2026-12-03T08:00:00Z', BilledCost: '-0.02' }));
  assert.equal(account.measures[0].amount, 0.08);
  assert.match(account.measures[0].note, /through 2026-12-03/);
  assert.deepEqual(account.spendDays.map(({ date, amount }) => [date, amount]), [['2026-12-02', 0.10], ['2026-12-03', null]]);
  const netCredit = await read(rows({ ...row, BilledCost: '-2' }));
  assert.deepEqual(netCredit.measures, []);
  assert.ok(netCredit.missing.some(({ note }) => note === 'billing period has a net credit'));
});

test('a reported credit removes only its day and only from the same or an older observation', async () => {
  const otherDay = { ...row, ChargePeriodStart: '2026-12-03T08:00:00Z', BilledCost: 5 };
  const observed = await read(rows({ ...row, BilledCost: 10 }, { ...row, ChargePeriodStart: row.BillingPeriodStart, BilledCost: 3 }), { now: now - 60_000 });
  const record = (history, account) => recordMeasureHistory(history, createUsageStatus([account]), {
    now, spendDays: { [account.id]: account.spendDays },
  });
  const history = record(emptyMeasureHistory(), observed);
  for (const credit of [-2, -12]) {
    const answer = rows({ ...row, BilledCost: credit }, otherDay);
    const older = await read(answer, { now: now - 120_000 });
    assert.deepEqual(record(history, older), history);
    const latest = record(history, await read(answer));
    assert.ok(isMeasureHistory(latest));
    assert.deepEqual(latest.series[observed.id].spend.days.map(({ date, amount }) => [date, amount]),
      [['2026-12-01', 3], ['2026-12-03', 5]]);
    assert.deepEqual(record(latest, observed), latest);
  }
});
