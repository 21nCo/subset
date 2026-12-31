import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus } from '../dist/index.js';
import { buildAccount, notBuilt } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';

const start = Date.parse('2026-12-01T00:00:00Z');
const profile = { id: 'gateway', label: 'Work', provider: 'vercel-ai-gateway', scope: 'team_A' };
const adapter = registry[profile.provider];
const credit = (amount) => ({ id: 'credit', type: 'credit', label: 'Balance', unit: 'USD', amount, basis: 'provider-reported', expiresAt: null });
const budget = { id: 'budget', type: 'budget', label: 'Team', basis: 'provider-reported', unit: 'USD',
  limit: 20, used: 10, remaining: null, period: 'month', resetsAt: null, covers: 'Team', atLimit: 'stops' };
const success = (amount) => ({ callId: 'credits', measures: [credit(amount)] });
const budgets = { callId: 'budgets', measures: [budget] };
const failure = (kind, callId = 'budgets') => ({ callId, measures: [],
  missing: [{ measure: callId === 'budgets' ? 'budget' : 'credit', reason: 'failed' }],
  error: { kind, message: 'Could not read.', retryAfterMs: null } });
function build(parts, previous, at = start) {
  const result = buildAccount(adapter, profile, { parts }, at, previous);
  assert.ok(isUsageStatus(createUsageStatus([result])));
  return result;
}

test('successful parts always replace earlier values in reader order', () => {
  const old = build([success(1), budgets]);
  const next = build([success(2), failure('provider_down')], old, start + 1000);
  assert.equal(next.measures[0].amount, 2);
  assert.equal(next.observedAt, new Date(start + 1000).toISOString());
});

test('a failed part keeps its own time through repeated failures or is missing without old values', () => {
  const parts = [success(2), failure('timeout')];
  const cold = build(parts);
  assert.deepEqual(cold.missing, [{ measure: 'budget', reason: 'failed' }]);
  const old = build([success(1), budgets]);
  const second = build(parts, old, start + 1000);
  const next = build(parts, second, start + 2000);
  assert.deepEqual(next.measures[1], { ...budget, asOf: old.observedAt });
  assert.deepEqual(next.missing, []);
  assert.equal(next.errors[0].kind, 'timeout');
});

test('a failed part makes the account partial unless a stronger state applies', () => {
  assert.equal(build([success(1), failure('bad_answer')]).state, 'partial');
  assert.equal(build([failure('bad_answer')]).state, 'unavailable');
  assert.equal(build([{ ...success(1), blocked: true }, failure('bad_answer')]).state, 'blocked');
  for (const reason of ['no_permission', 'plan_required']) {
    const omission = { ...failure(reason), missing: [{ measure: 'budget', reason, optional: true }] };
    const account = build([success(1), omission], build([success(1), budgets]));
    assert.equal(account.state, 'ok');
    assert.equal(account.measures.length, 1);
    assert.deepEqual(account.errors, []);
    assert.deepEqual(account.failures, []);
  }
});

test('a 429 on the second call keeps the fresh first result and reports the wait', () => {
  const limited = build([success(2), failure('rate_limited')], build([success(1), budgets]), start + 5000);
  assert.equal(limited.measures[0].amount, 2);
  assert.equal(limited.failures[0].kind, 'rate_limited');
  assert.equal(limited.state, 'partial');
});

test('first key refusal overrides blocked, second key refusal drops only its own values', () => {
  const old = build([success(1), budgets]);
  const first = build([failure('key_rejected', 'credits'), { ...budgets, blocked: true }], old);
  assert.equal(first.state, 'unauthorized');
  assert.equal(first.measures[0].amount, 1);
  assert.match(first.errors[0].message, /and restart Subset/);
  const second = build([success(3), failure('key_rejected')], old);
  assert.equal(second.state, 'partial');
  assert.deepEqual(second.measures, [credit(3)]);
  assert.equal(second.missing[0].reason, 'failed');
  assert.deepEqual(second.rejectedSlots, ['team']);
  assert.deepEqual(second.failures, []);
});

test('a missing optional key or scope is an omission without a wait', () => {
  const skipped = { callId: 'budgets', measures: [], missing: [{ measure: 'budget', reason: 'needs_scope' }] };
  const cold = build([failure('provider_down', 'credits'), skipped]);
  assert.equal(cold.state, 'unavailable');
  assert.equal(cold.observedAt, null);
  for (const [kind, reason] of [['missing_key', 'needs_second_key'], ['wrong_scope', 'needs_scope']]) {
    const account = buildAccount(adapter, { ...profile, scope: undefined }, { parts: [success(1), failure(kind)] }, start);
    assert.equal(account.state, 'ok');
    assert.equal(account.missing[0].reason, reason);
    assert.deepEqual(account.failures, []);
  }
});

test('blocked considers the full result before the limit of 30, labels are cleaned and unknown readers stay unsupported', async () => {
  const measures = Array.from({ length: 31 }, (_, i) => ({ ...budget, id: 'b' + i }));
  const account = buildAccount(adapter, profile, { plan: 'Test\nplan', parts: [
    { ...budgets, measures: measures.slice(0, 30) }, { ...budgets, measures: measures.slice(30), blocked: true },
  ] }, start);
  assert.equal(account.state, 'blocked');
  assert.equal(account.plan, 'Testplan');
  assert.equal(account.measuresLeftOut, 1);
  assert.deepEqual(account.measures, measures.slice(0, 30));
  const stub = buildAccount(adapter, profile, await notBuilt(), start);
  assert.equal(stub.state, 'unsupported');
  assert.equal(stub.errors.length, 1);
  assert.match(stub.errors[0].message, /not built yet/);
});

test('Claude uses the newer usable source and retains a live error beside a newer snapshot', async () => {
  const { newestUsage } = await import('../dist/providers/claude-code/read.js');
  const snapshot = { state: 'ok', windows: [{ usedPercent: 20 }], observedAt: new Date(start).toISOString(), errors: [] };
  const live = { ...snapshot, windows: [{ usedPercent: 10 }], observedAt: new Date(start - 1).toISOString() };
  assert.equal(newestUsage(snapshot, live).windows[0].usedPercent, 20);
  assert.equal(newestUsage(snapshot, { ...live, observedAt: new Date(start + 1).toISOString() }).windows[0].usedPercent, 10);
  const failed = newestUsage(snapshot, { ...live, state: 'unauthorized', errors: [{ kind: 'key_rejected' }],
    nextReadAt: new Date(start + 60_000).toISOString() });
  assert.equal(failed.state, 'unauthorized');
  assert.equal(failed.errors[0].kind, 'key_rejected');
  assert.equal(failed.observedAt, snapshot.observedAt);
  assert.equal(failed.windows[0].usedPercent, 20);
});

test('a retained quota is not written again at the fresh credit observation time', async () => {
  const { registry } = await import('../dist/providers/registry.js');
  const { createUsageStatus } = await import('../dist/index.js');
  const { emptyUsageHistory, recordUsageHistory } = await import('../dist/history.js');
  const adapter = registry.openrouter;
  const profile = { id: 'router', label: '', provider: 'openrouter', credentials: { key: 'OPENROUTER_KEY' } };
  const quota = { limitId: 'free', label: 'Free', kind: 'provider-reported-quota', usedPercent: 25,
    remainingPercent: 75, remainingKind: 'provider-reported-quota', durationMinutes: 1440, resetsAt: null };
  const credit = { type: 'credit', id: 'balance', label: 'Balance', amount: 10, basis: 'provider-reported', unit: 'USD', expiresAt: null };
  const firstAt = Date.parse('2026-12-01T12:00:00Z');
  const nextAt = firstAt + 300_000;
  const first = buildAccount(adapter, profile, { parts: [{ callId: 'key', windows: [quota], measures: [] }] }, firstAt);
  const next = buildAccount(adapter, profile, { parts: [{ callId: 'credits', measures: [credit] },
    { callId: 'key', measures: [], error: { kind: 'provider_down', message: 'Could not read quota', retryAfterMs: null } }] }, nextAt, first);
  const history = recordUsageHistory(emptyUsageHistory(), createUsageStatus([first], new Date(firstAt)), firstAt);
  assert.equal(next.observedAt, new Date(nextAt).toISOString());
  assert.equal(next.windows[0].asOf, first.observedAt);
  assert.deepEqual(recordUsageHistory(history, createUsageStatus([next], new Date(nextAt)), nextAt), history);
});

test('Claude live spend is retained when neither source has quota windows', async () => {
  const { newestUsage } = await import('../dist/providers/claude-code/read.js');
  const snapshot = { observedAt: null, state: 'unavailable', windows: [], errors: [], plan: null };
  const spend = { used: 12, limit: null, includedUsed: null, periodStart: null, periodEnd: null };
  const live = { ...snapshot, observedAt: '2026-12-01T12:00:00Z', state: 'partial', spend, errors: [{ code: 'missing_quota' }] };
  assert.deepEqual(newestUsage(snapshot, live).spend, spend);
});
