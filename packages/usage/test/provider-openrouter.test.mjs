import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus } from '../dist/index.js';
import { emptyMeasureHistory, recordMeasureHistory } from '../dist/measure-history.js';
import { registry } from '../dist/providers/registry.js';
import { readProvider } from './provider-reader.mjs';

const now = Date.parse('2026-12-05T00:30:00Z');
const answer = (data) => ({ ok: true, json: { data } });
const failure = (status, retryAfterMs = null) => ({ ok: false, status, retryAfterMs, code: null,
  kind: { 401: 'key_rejected', 403: 'no_permission', 429: 'rate_limited', 503: 'provider_down' }[status] });
const credits = answer({ total_credits: 50, total_usage: 20, grant_credits: 10, grant_usage: 4 });
const activity = answer([
  { date: '2026-12-04', usage: 2, byok_usage_inference: 600 },
  { date: '2026-12-01', usage: 4 },
  { date: '2026-12-04', usage: 5 },
  { date: '2026-11-30', usage: 12 },
  { date: '2026-12-05', usage: 15 },
]);
const budgets = answer([{ id: 'workspace-budget', name: 'Work\n' + 'a'.repeat(100), limit_usd: 40, reset_interval: 'monthly' }]);
const read = async (answers, options) => {
  const account = await readProvider(registry.openrouter, { key: answer({ is_management_key: true }), ...answers }, { now, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
};

test('management key reads credits, completed UTC spend and workspace budgets', async () => {
  const account = await read({ credits, activity, budgets }, { scope: 'work' });
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.measures, [
    { id: 'balance', label: 'Credit balance', basis: 'calculated', type: 'credit', unit: 'USD', amount: 30, expiresAt: null },
    { id: 'grant', label: 'Grant credits', basis: 'calculated', type: 'credit', unit: 'USD', amount: 6, expiresAt: null, partOf: 'balance' },
    { id: 'spend', label: 'Spend this month', basis: 'provider-reported', type: 'spend', unit: 'USD', amount: 11,
      periodStart: '2026-12-01', periodEnd: '2026-12-05', note: 'through 2026-12-04 UTC' },
    { id: 'budgets:id:workspace-budget', label: 'Work' + 'a'.repeat(76), basis: 'provider-reported', type: 'budget', unit: 'USD',
      limit: 40, used: null, remaining: null, period: 'month', resetsAt: null, covers: 'Workspace', atLimit: 'unknown' },
  ]);
  assert.deepEqual(account.spendDays, [['2026-12-01', 4], ['2026-12-04', 7]].map(([date, amount]) =>
    ({ measureId: 'spend', date, amount, currency: 'USD', timeZone: 'UTC', basis: 'reported' })));
});

test('Activity and Budgets permission denials leave readable credit current', async () => {
  for (const status of [401, 403]) {
    const account = await read({ credits, activity: failure(status), budgets: failure(status) }, { scope: 'work' });
    assert.equal(account.state, 'ok');
    assert.deepEqual(account.errors, []);
    assert.deepEqual(account.failures, []);
    assert.deepEqual(account.measures.map(({ id }) => id), ['balance', 'grant']);
    assert.deepEqual(account.missing.filter((entry) => entry.measure !== 'quota'), ['spend', 'budget'].map((measure) =>
      ({ measure, reason: 'no_permission', optional: true, note: 'this key may not read it' })));
  }
});

test('without a workspace, the workspace budget call is skipped', async () => {
  const account = await read({ credits, activity });
  assert.equal(account.state, 'ok');
  assert.ok(account.missing.some(({ measure, reason }) => measure === 'budget' && reason === 'needs_scope'));
});

test('a negative balance and a zero workspace budget do not block a management account', async () => {
  const account = await read({ credits: answer({ total_credits: 10, total_usage: 11 }), activity,
    budgets: answer([{ limit_usd: 0, reset_interval: null }]) }, { scope: 'work' });
  assert.equal(account.state, 'ok');
  assert.equal(account.measures[0].amount, -1);
  assert.equal(account.measures.find(({ type }) => type === 'budget').limit, 0);
});

test('an ordinary key stays usable after a 401 or 403 from credits and uses only budgets[]', async () => {
  for (const status of [401, 403]) for (const remaining of [7, 0, -2]) {
    const account = await read({ credits: failure(status), key: answer({
      limit: 100, limit_remaining: 42, budgets: [{ type: 'key_limit', limit_usd: 10, spend_usd: 3, remaining_usd: remaining, resets_at: '2027-01-01T00:00:00Z' }],
      free_model_daily_requests: { limit: 50, used: 10, remaining: 40 },
    }) }, { scope: 'work' });
    assert.equal(account.state, remaining <= 0 ? 'blocked' : 'ok');
    assert.deepEqual(account.errors, []);
    assert.deepEqual(account.measures.map(({ type, limit, used, remaining, resetsAt }) => [type, limit, used, remaining, resetsAt]),
      [['budget', 10, 3, remaining, '2027-01-01T00:00:00Z']]);
    assert.deepEqual(account.windows, [{ limitId: 'free_model_daily_requests', label: 'Free model requests',
      kind: 'provider-reported-quota', usedPercent: 20, usedKind: 'calculated-estimate', remainingPercent: 80,
      remainingKind: 'calculated-estimate', durationMinutes: 1440, resetsAt: '2026-12-06T00:00:00.000Z' }]);
  }
});

test('blocked considers all ordinary budgets before the shared display cap', async () => {
  const account = await read({ credits: failure(403), key: answer({ budgets: Array.from({ length: 31 }, (_, i) =>
    ({ limit_usd: 10, spend_usd: i === 30 ? 10 : 0, remaining_usd: i === 30 ? 0 : 10 })) }) });
  assert.equal(account.state, 'blocked');
  assert.equal(account.measures.length, 30);
  assert.equal(account.measuresLeftOut, 1);
  assert.ok(account.measures.every((measure) => measure.remaining === 10));
});

test('a refused key is reported when both the credits and current-key endpoints reject it', async () => {
  const account = await read({ credits: failure(401), key: failure(401), activity: failure(401) });
  assert.equal(account.state, 'unauthorized');
  assert.equal(account.errors[0].kind, 'key_rejected');
  assert.match(account.errors[0].message, /and restart Subset/);
});

test('the first UTC day has no completed day and no spend amount', async () => {
  const account = await read({ credits }, { now: Date.parse('2026-12-01T23:59:59Z') });
  assert.equal(account.state, 'ok');
  assert.ok(!account.measures.some(({ type }) => type === 'spend'));
  assert.equal(account.spendDays, undefined);
  assert.ok(account.missing.some(({ measure, reason, note }) =>
    measure === 'spend' && reason === 'no_figure' && note === 'no completed day yet'));
});

test('429 on activity keeps fresh credit and the earlier spend observation', async () => {
  const previous = await read({ credits, activity });
  const account = await read({ credits: answer({ total_credits: 60, total_usage: 20 }), activity: failure(429, 120_000) },
    { previous, now: now + 300_000 });
  assert.equal(account.state, 'partial');
  assert.equal(account.measures[0].amount, 40);
  assert.equal(account.observedAt, new Date(now + 300_000).toISOString());
  assert.equal(account.measures[1].asOf, previous.observedAt);
  assert.equal(account.failures[0].retryAfterMs, 120_000);
  assert.equal(account.spendDays, undefined);
});

test('reporting the same days again replaces the earlier daily amounts', async () => {
  let history = emptyMeasureHistory();
  for (const [offset, usage] of [[0, 2], [300_000, 3]]) {
    const account = await read({ credits, activity: answer([{ date: '2026-12-04', usage }]) }, { now: now + offset });
    history = recordMeasureHistory(history, createUsageStatus([account]), {
      now: now + offset, spendDays: { [account.id]: account.spendDays },
    });
  }
  assert.deepEqual(history.series['test-account'].spend.days, [{ date: '2026-12-04', amount: 3, basis: 'reported' }]);
});

test('unknown activity figures never produce a partial sum or a zero for an unreported day', async () => {
  for (const rows of [[], [{ date: '2026-12-01', usage: 1 }, { date: '2026-12-04', usage: '2' }]]) {
    const account = await read({ credits, activity: answer(rows) });
    assert.equal(account.state, 'partial');
    assert.ok(!account.measures.some(({ type }) => type === 'spend'));
    assert.equal(account.spendDays, undefined);
    assert.ok(account.missing.some(({ measure, reason }) => measure === 'spend' && reason === 'unknown'));
  }
});

test('a gap at the end of the activity response does not extend its reported coverage', async () => {
  const account = await read({ credits, activity: answer([{ date: '2026-12-02', usage: 1 }]) });
  const spend = account.measures.find(({ type }) => type === 'spend');
  assert.equal(spend.periodEnd, '2026-12-03');
  assert.equal(spend.note, 'through 2026-12-02 UTC');
});

test('an owner ordinary key can report account credits and a blocked key budget together', async () => {
  const account = await read({ credits, key: answer({ is_management_key: false,
    budgets: [{ type: 'key_limit', limit_usd: 10, spend_usd: 10, remaining_usd: 0 }] }) });
  assert.equal(account.state, 'blocked');
  assert.equal(account.measures.find(({ id }) => id === 'balance').amount, 30);
  assert.equal(account.measures.find(({ type }) => type === 'budget').remaining, 0);
});

test('a management key without billing permission still reads workspace spend and budgets', async () => {
  const account = await read({ credits: failure(403), activity, budgets,
    key: answer({ is_management_key: true, budgets: [{ limit_usd: 1, remaining_usd: 0 }] }) }, { scope: 'work' });
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.measures.map(({ type }) => type), ['spend', 'budget']);
});

test('OpenRouter keeps separate observations for account credits and a blocked key', async () => {
  const key = answer({ is_management_key: false,
    budgets: [{ type: 'key_limit', limit_usd: 10, spend_usd: 10, remaining_usd: 0 }] });
  const previous = await read({ credits, key });
  const outage = await read({ credits: failure(503), key }, { now: now + 300_000, previous });
  assert.equal(outage.state, 'blocked');
  assert.equal(outage.measures.find(({ type }) => type === 'budget').remaining, 0);
  assert.equal(outage.measures.find(({ id }) => id === 'balance').asOf, previous.observedAt);

  const keyOutage = await read({ credits, key: failure(503), activity },
    { now: now + 300_000, previous });
  assert.equal(keyOutage.state, 'blocked');
  assert.equal(keyOutage.measures.find(({ type }) => type === 'budget').asOf, previous.observedAt);
  assert.ok(keyOutage.errors.some(({ kind }) => kind === 'provider_down'));
});

test('a skipped first-day activity call cannot make a failed credits read current', async () => {
  const account = await read({ credits: failure(503) }, { now: Date.parse('2026-12-01T23:59:59Z') });
  assert.equal(account.observedAt, null);
  assert.equal(account.state, 'unavailable');
  assert.ok(account.missing.some(({ note }) => note === 'no completed day yet'));
});
