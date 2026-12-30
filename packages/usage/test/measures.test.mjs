import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { agentUsageResult, createUsageStatus, isUsageStatus, readUsageStatus, USAGE_PROVIDERS, usageFreshness, usageText } from '../dist/index.js';
import { cleanLabel, measuresOf, missingMakesPartial, sumSpend } from '../dist/measures.js';
import { accountBadge, providerMeta } from '../dist/present.js';

const fixture = JSON.parse(readFileSync(new URL('fixtures/measures.json', import.meta.url)));
const now = new Date(fixture.generatedAt);
const example = (id) => fixture.accounts.find((item) => item.id === id);
const account = { id: 'a', label: 'Personal', provider: 'amp', source: 'Example', observedAt: fixture.generatedAt,
  plan: null, state: 'ok', windows: [], resetCredits: null, errors: [] };
const status = (patch) => createUsageStatus([{ ...account, ...patch }], now);
const valid = (patch) => isUsageStatus(status(patch));
const text = (patch) => usageText(status(patch), now);
const [credit] = example('credit_expiring').measures;
const [spend, budget] = example('budget_month').measures;
const [plan] = example('entitlement_hours').measures;

test('the shared status covers the contract and reads unchanged', () => {
  assert.ok(isUsageStatus(fixture));
  assert.deepEqual(readUsageStatus(fixture), { status: fixture, leftOut: 0 });
  const values = (list, key) => [...new Set(list.map((item) => item[key]))].sort();
  assert.deepEqual(values(fixture.accounts, 'state'), ['blocked', 'ok', 'partial', 'unauthorized', 'unavailable', 'unsupported']);
  assert.deepEqual(values(fixture.accounts.flatMap((a) => a.measures ?? []), 'type'), ['budget', 'credit', 'entitlement', 'spend']);
  assert.deepEqual(values(fixture.accounts.flatMap((a) => a.errors), 'kind'), ['bad_answer', 'key_rejected', 'missing_key',
    'newer_version', 'no_permission', 'plan_required', 'provider_down', 'rate_limited', 'timeout', 'wrong_scope']);
  assert.deepEqual(values(fixture.accounts.flatMap((a) => a.missing ?? []), 'reason'), ['failed', 'needs_scope', 'needs_second_key',
    'no_figure', 'no_permission', 'none_set', 'not_offered', 'other_currency', 'plan_required', 'unknown']);
});

test('strict measures require real dates, finite numbers and known types, units and options', () => {
  for (const [base, invalid] of [
    [credit, { amount: null }], [credit, { amount: undefined }], [credit, { amount: NaN }], [credit, { unit: 'hours' }],
    [credit, { expiresAt: '2026-02-30' }], [credit, { asOf: 'nonsense' }], [credit, { expiryCovers: 'some' }],
    [credit, { type: 'limit' }], [credit, { id: '' }], [credit, { basis: 'reported' }], [credit, { note: 'n'.repeat(161) }],
    [spend, { amount: -1 }], [spend, { amount: Infinity }], [spend, { unit: 'EUR' }], [spend, { periodEnd: 'yesterday' }],
    [budget, { limit: -1 }], [budget, { used: -1 }], [budget, { period: 'year' }], [budget, { remaining: Infinity }],
    [budget, { atLimit: false }], [budget, { limit: null, used: null }], [budget, { covers: 'Team\nname' }],
    [plan, { included: -1 }], [plan, { endsOn: '2026-04-31' }], [plan, { endsOn: fixture.generatedAt }],
    [plan, { remaining: null, included: null }], [plan, { unit: 'minutes' }],
  ]) assert.equal(valid({ measures: [{ ...base, ...invalid }] }), false, JSON.stringify(invalid));
  assert.ok(valid({ measures: [{ ...plan, remaining: -10 }, { ...budget, remaining: -1 }] }));
  const window = { limitId: 'quota', label: 'Quota', kind: 'provider-reported-quota', usedPercent: -1, remainingPercent: 95,
    remainingKind: 'provider-reported-quota', durationMinutes: 60, resetsAt: null };
  assert.equal(valid({ windows: [window] }), false);
});

test('labels, notes, marks, counts and account fields are bounded', () => {
  for (const label of ['a\nb', 'a\u007fb', 'a\u0085b', 'a'.repeat(81), 'a'.repeat(79) + '😀']) {
    assert.equal(valid({ measures: [{ ...credit, label }] }), false);
    const cleaned = cleanLabel(label);
    assert.ok(cleaned.length <= 80 && !/[\p{Cc}\uD800-\uDFFF]/u.test(cleaned));
    assert.ok(valid({ measures: [{ ...credit, label: cleaned }] }));
  }
  assert.equal(cleanLabel('a\nb'), 'ab');
  const measures = Array.from({ length: 30 }, (_, i) => ({ ...credit, id: `balance-${i}` }));
  const missing = Array.from({ length: 30 }, () => ({ measure: 'credit', reason: 'unknown' }));
  assert.ok(valid({ measures, missing, hidden: true, pinned: true, nextReadAt: null, measuresLeftOut: 0 }));
  for (const patch of [{ measures: [...measures, credit] }, { missing: [...missing, missing[0]] }, { measures: Array(1) }, { windows: Array(1) },
    { missing: [{ measure: 'credit', reason: 'wrong' }] }, { hidden: false }, { pinned: 1 }, { nextReadAt: 'bad' },
    { staleAfterMs: -1 }, { staleAfterMs: Infinity }, { sameAs: 'a' }, { sameAs: '../bad' }, { measuresLeftOut: 1.5 },
    { measuresLeftOut: -1 }, { errors: [{ code: 'error', kind: 'future', message: '' }] }]) assert.equal(valid(patch), false);
  assert.ok(valid({ errors: [{ code: 'old', message: '' }] }));
});

test('a newer provider, state, type or unit loses only its own values', () => {
  const before = { ...account, id: 'before' };
  const after = { ...account, id: 'after' };
  for (const patch of [{ provider: 'future' }, { state: 'future' }, { measures: [{ ...credit, type: 'future' }] },
    { measures: [{ ...credit, unit: 'future' }] }, { measures: [{ ...credit, amount: null }] }, { errors: [null] }]) {
    const raw = createUsageStatus([before, { ...account, plan: 'old plan', measures: [credit], ...patch }, after]);
    assert.equal(isUsageStatus(raw), false);
    const read = readUsageStatus(raw);
    assert.equal(read.leftOut, 0);
    assert.ok(isUsageStatus(read.status));
    const [a, item, b] = read.status.accounts;
    assert.equal(a, before);
    assert.equal(b, after);
    assert.deepEqual([item.id, item.label, item.windows, item.measures, item.plan, item.observedAt], ['a', 'Personal', [], undefined, null, null]);
    const wrong = patch.errors || patch.measures?.[0].amount === null;
    assert.deepEqual([item.provider, item.state, item.errors[0].kind], wrong
      ? ['amp', 'unavailable', 'bad_answer'] : ['unknown', 'unsupported', 'newer_version']);
  }
  assert.equal(USAGE_PROVIDERS.includes('unknown'), false);
  assert.ok(providerMeta.unknown.name);
  const unsupported = { provider: 'unknown', state: 'unsupported', errors: [{ code: 'stored', kind: 'newer_version', message: '' }] };
  assert.ok(valid(unsupported));
  assert.equal(valid({ ...unsupported, errors: [] }), false);
  assert.equal(valid({ ...unsupported, state: 'ok' }), false);
});

test('only a broken frame fails the read, and only the first 50 slots with usable distinct IDs can remain', () => {
  for (const patch of [{ viewId: 'another' }, { schemaVersion: 2 }, { generatedAt: 'bad' }, { accounts: {} }]) {
    assert.equal(readUsageStatus({ ...fixture, ...patch }), null);
  }
  const accounts = Array.from({ length: 51 }, (_, i) => ({ ...account, id: `a${i}` }));
  const first = createUsageStatus(accounts.slice(0, 50), now);
  assert.ok(isUsageStatus(first));
  assert.equal(isUsageStatus(createUsageStatus(accounts)), false);
  assert.deepEqual(readUsageStatus(createUsageStatus(accounts, now)), { status: first, leftOut: 1 });
  const mixed = readUsageStatus(createUsageStatus([account, account, null, { id: '../bad' }, ...accounts]));
  assert.equal(mixed.leftOut, 8);
  assert.equal(mixed.status.accounts.at(-1).id, 'a45');
});

test('legacy balances, included amounts and caps keep their amounts and exact fallback text', () => {
  const balance = (label, amount, note) => ({ label, amount, currency: 'USD', kind: 'provider-reported-balance', note });
  const factory = { provider: 'factory-droid', balances: [balance('Extra usage balance', 2.5)] };
  const amp = { balances: [balance('Credits remaining', 8, 'Includes Amp Free'), balance('Amp Free left today', 2, 'Resets daily')] };
  assert.equal(measuresOf(factory)[0].amount, 2.5);
  assert.deepEqual(measuresOf(amp).map((m) => m.amount), [8, 2]);
  assert.equal(measuresOf(amp)[1].partOf, measuresOf(amp)[0].id);
  assert.equal(text(amp), 'Personal (amp; ok; source Example; observed 2026-12-29T12:00:00Z; Current): Credits remaining: USD 8.00 (Includes Amp Free); Amp Free left today: USD 2.00 (Resets daily)');
  const cursor = { provider: 'cursor', spend: { kind: 'provider-reported-spend', currency: 'USD', used: 0, limit: 50,
    includedUsed: 12, periodStart: null, periodEnd: null } };
  const [usage, cap, included] = measuresOf(cursor);
  assert.deepEqual([usage.amount, cap.limit, cap.used, cap.remaining, cap.period, cap.atLimit, included.amount], [0, 50, 0, null, 'unknown', 'unknown', 12]);
  assert.equal(text(cursor), 'Personal (cursor; ok; source Example; observed 2026-12-29T12:00:00Z; Current): USD 0 on-demand spend of 50 limit; spending cap is not remaining subscription quota');
  assert.deepEqual(measuresOf({ balances: [balance('Credits', 0, 'Unlimited')] }), []);
  assert.ok(valid({ balances: [balance('Wallet', -3.2)] }));
  assert.match(text({ balances: [balance('Wallet', -3.2)] }), /USD 3\.20 owed/);
});

test('prints owed credit, remaining-only budgets, plan units, notes, wait and missing reasons without inventing values', () => {
  assert.match(text(example('credit_owed')), /USD 3\.20 owed/);
  assert.match(text(example('provider_credits')), /500 credits/);
  assert.doesNotMatch(text(example('provider_credits')), /USD|\$/);
  assert.match(text(example('budget_remaining')), /USD 25 remaining/);
  assert.doesNotMatch(text(example('budget_remaining')), /limit|%/i);
  assert.match(text(example('entitlement_hours')), /60 hours included/);
  assert.match(text(example('entitlement_contract')), /ends on 2026-12-31/);
  assert.match(text(example('spend_estimate')), /estimate/);
  assert.match(text(example('error_rate_limited')), /next try not before 2026-12-29/);
  assert.match(text(example('budget_month')), /2 measures left out/);
  assert.match(text(example('missing_other_currency')), /other currency/);
  assert.doesNotMatch(text(example('missing_other_currency')), /USD|\$/);
  for (const item of fixture.accounts.filter((a) => a.id.startsWith('no_figure_'))) {
    assert.ok(text(item).includes(item.missing[0].note));
    assert.doesNotMatch(text(item), /USD 0/);
  }
});

test('local Cursor usage text gives the included amount with and without a limit', () => {
  const included = { kind: 'provider-reported-spend', currency: 'USD', label: 'Included usage',
    used: 5, limit: 20, includedUsed: null, periodStart: null, periodEnd: null };
  const cursor = { provider: 'cursor-local', spend: included };
  assert.match(text(cursor), /Included usage: USD 5 used of USD 20 limit$/);
  assert.match(text({ ...cursor, spend: { ...included, limit: null } }), /Included usage: USD 5 used$/);
});

test('missing reasons make only required failures partial', () => {
  for (const item of fixture.accounts.filter((a) => a.missing)) {
    assert.equal(missingMakesPartial(item.missing), item.state === 'partial', item.id);
    assert.equal(missingMakesPartial(item.missing[0]), item.state === 'partial', item.id);
  }
  assert.equal(missingMakesPartial([]), false);
  assert.equal(missingMakesPartial([{ reason: 'no_figure' }, { reason: 'no_permission', optional: true }]), false);
  assert.equal(missingMakesPartial([{ reason: 'no_figure' }, { reason: 'failed' }]), true);
});

test('parts name a whole in this account and totals explain omitted accounts', () => {
  const part = { ...spend, id: 'due', partOf: spend.id };
  assert.ok(valid({ measures: [part, spend] }));
  assert.equal(valid({ measures: [part] }), false);
  assert.equal(valid({ measures: [{ ...part, partOf: part.id }] }), false);
  assert.equal(valid({ measures: [spend, spend] }), false);
  const original = { ...account, measures: [spend, part] };
  const copy = { ...original, id: 'b', sameAs: original.id };
  assert.deepEqual(sumSpend([original, copy, example('spend_no_period'), example('credit_owed')]), { total: 10, leftOut: [
    { accountId: 'b', reason: 'sameAs' }, { accountId: 'spend_no_period', reason: 'unknown_period' },
    { accountId: 'credit_owed', reason: 'no_spend' }] });
  assert.deepEqual(sumSpend([{ ...original, hidden: true }, copy, { ...copy, id: 'c' }]), { total: 10,
    leftOut: [{ accountId: 'a', reason: 'hidden' }, { accountId: 'c', reason: 'sameAs' }] });
});

test('freshness uses the account interval for text and badge, defaulting to five minutes', () => {
  const hour = 3_600_000;
  const slow = { ...account, staleAfterMs: 12 * hour };
  const later = now.getTime() + hour;
  assert.equal(usageFreshness(account.observedAt, later, slow.staleAfterMs), 'Current');
  assert.equal(accountBadge(slow, later).label, 'Up to date');
  assert.equal(accountBadge(account, later).label, 'Stale');
  assert.match(usageText(status({}), new Date(later)), /Stale \(older than 5 minutes\)/);
  assert.match(usageText(status(slow), new Date(later)), /Current/);
  assert.match(usageText(status(slow), new Date(later + 12 * hour)), /Stale \(older than 12 hours\)/);
});

test('agent structured content keeps marks but drops internal fields, and text counts hidden accounts', () => {
  const hidden = { ...account, hidden: true, pinned: true, label: 'Never print', identity: 'internal', spendDays: [],
    workspaceId: 'internal', retryAfterMs: 1 };
  const result = agentUsageResult({ ...createUsageStatus([hidden, { ...account, id: 'b', sameAs: hidden.id,
    errors: [{ code: 'wait', message: 'Try later.', retryAfterMs: 10 }] }]), spendDays: {} });
  assert.equal(result.structuredContent.accounts[0].pinned, true);
  assert.equal(result.structuredContent.accounts[0].hidden, true);
  assert.doesNotMatch(JSON.stringify(result), /identity|workspaceId|spendDays|retryAfterMs|internal/);
  assert.doesNotMatch(result.text, /Never print|same as/);
  assert.match(result.text, /Personal.*\n1 account hidden\.$/);
  assert.equal(agentUsageResult(createUsageStatus([hidden, { ...hidden, id: 'b' }])).text, '2 accounts hidden.');
});

test('text keeps the observation time but marks amounts kept after a refused key', () => {
  const result = text({ provider: 'openrouter', state: 'unauthorized', measures: [credit],
    errors: [{ code: 'key_rejected', kind: 'key_rejected', message: 'Key refused.' }] });
  assert.match(result, /observed .*; Key refused\)/);
  assert.match(result, /USD /);
  assert.doesNotMatch(result, /Current/);
});

test('Cursor’s included usage is visible without increasing paid spend', () => {
  const cursor = { ...account, provider: 'cursor-local', spend: { used: 3, limit: 50, includedUsed: 12,
    periodStart: '2026-12-01', periodEnd: '2027-01-01' } };
  assert.equal(sumSpend([cursor]).total, 3);
  assert.equal(measuresOf(cursor).find(({ id }) => id === 'included').used, 12);
  assert.equal(measuresOf(cursor).find(({ id }) => id === 'included').type, 'budget');
});
