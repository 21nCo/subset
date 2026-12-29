import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus } from '../dist/index.js';
import { emptyUsageHistory, HISTORY_MAX_AGE_MS, recordUsageHistory } from '../dist/history.js';
import { emptyMeasureHistory, isMeasureHistory, recordMeasureHistory, removeMeasureAccount } from '../dist/measure-history.js';
import { isSpendDay } from '../dist/measures.js';

const credit = { id: 'wallet', label: 'Wallet', basis: 'provider-reported', type: 'credit', unit: 'USD', amount: 7, expiresAt: null };
const spend = { id: 'bill', label: 'Bill', basis: 'provider-reported', type: 'spend', unit: 'USD', amount: 10,
  periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z' };
const account = (observedAt, measures, id = 'a') => ({ id, label: 'Private name', provider: 'cursor', source: 'Example',
  observedAt, plan: null, state: 'ok', windows: [], resetCredits: null, errors: [], measures });
const record = (history, at, measures, options = {}) => recordMeasureHistory(history, createUsageStatus([account(at, measures)]),
  { now: Date.parse(at), timeZone: 'UTC', ...options });
const read = (history, at, amount, patch = {}, provider = 'cursor') => recordMeasureHistory(history,
  createUsageStatus([{ ...account(at, [{ ...spend, amount, ...patch }]), provider }]), { now: Date.parse(at) });
const days = (history) => history.series.a.bill.days;

test('first day has no delta, then a gap gives one range and later reads replace it against the same base', () => {
  let h = read(emptyMeasureHistory(), '2026-12-10T10:00Z', 10);
  h = read(h, '2026-12-10T18:00Z', 12);
  assert.deepEqual(days(h), []);
  const before = JSON.stringify(h);
  const later = read(h, '2026-12-13T02:00Z', 16);
  assert.equal(JSON.stringify(h), before);
  assert.deepEqual(days(later), [{ date: '2026-12-13', fromDate: '2026-12-11', amount: 4, basis: 'calculated' }]);
  const updated = read(later, '2026-12-13T15:00Z', 19);
  assert.deepEqual(days(updated), [{ date: '2026-12-13', fromDate: '2026-12-11', amount: 7, basis: 'calculated' }]);
  const { base, last } = updated.series.a.bill;
  assert.equal(base.amount, 12);
  assert.equal(last.amount, 19);
  assert.equal(last.periodStart, spend.periodStart);
  assert.ok(isMeasureHistory(updated));
  assert.deepEqual(read(updated, '2026-12-13T16:00Z', 12, { asOf: '2026-12-13T10:00Z' }), updated);
});

test('a new period counts from zero and leaves the end of the old one unknown', () => {
  for (const known of [true, false]) {
    const old = known ? {} : { periodStart: null, periodEnd: null };
    const next = known ? { periodStart: '2027-01-01T00:00:00Z', periodEnd: '2027-02-01T00:00:00Z' } : old;
    const provider = known ? 'cursor' : 'digitalocean';
    let h = read(emptyMeasureHistory(), '2026-12-29T12:00Z', 100, old, provider);
    h = read(h, '2027-01-02T12:00Z', 5, next, provider);
    assert.deepEqual(days(h), [{ date: '2027-01-02', fromDate: '2027-01-01', amount: 5, basis: 'calculated' }]);
    h = read(h, '2027-01-03T12:00Z', 7, next, provider);
    assert.deepEqual(days(h).at(-1), { date: '2027-01-03', amount: 2, basis: 'calculated' });
  }
});

test('a correction is unknown, including on repeat, and the next day starts from the corrected reading', () => {
  let h = read(emptyMeasureHistory(), '2026-12-10T12:00Z', 20);
  h = read(h, '2026-12-11T12:00Z', 22);
  h = read(h, '2026-12-11T14:00Z', 17);
  assert.deepEqual(h.series.a.bill.base, h.series.a.bill.last);
  assert.deepEqual(days(h), [{ date: '2026-12-11', amount: null, basis: 'calculated' }]);
  assert.deepEqual(read(h, '2026-12-11T14:00Z', 17), h);
  h = read(h, '2026-12-12T12:00Z', 18);
  assert.equal(days(h).at(-1).amount, 1);
  assert.ok(isMeasureHistory(h));
});

test('reported days use provider dates, replace each measure independently and never gain a calculated day', () => {
  const empty = read(emptyMeasureHistory(), '2026-12-10T10:00Z', 10, {}, 'openrouter');
  assert.deepEqual(days(read(empty, '2026-12-11T10:00Z', 10, {}, 'openrouter')), []);
  const row = { date: '2026-12-10', timeZone: 'America/Los_Angeles', amount: 5, currency: 'USD', basis: 'reported', measureId: 'bill' };
  const other = { ...row, measureId: 'second' };
  const measures = [spend, { ...spend, id: 'second' }];
  let h = record(emptyMeasureHistory(), '2026-12-11T02:00Z', measures, { spendDays: { a: [row, other] } });
  assert.equal(h.series.a.bill.timeZone, row.timeZone);
  assert.equal(h.series.a.bill.last.date, '2026-12-10');
  h = record(h, '2026-12-12T10:00Z', measures, { spendDays: { a: [{ ...row, amount: 3 }, { ...row, amount: 2 }] } });
  assert.deepEqual(days(h), [{ date: '2026-12-10', amount: 2, basis: 'reported' }]);
  assert.equal(h.series.a.second.days[0].amount, 5);
  assert.equal(h.series.a.second.days.length, 1);
  const next = read(h, '2026-12-13T10:00Z', 80);
  assert.deepEqual(days(next), days(h));
  assert.ok(isMeasureHistory(next));
  assert.ok(isSpendDay(row));
  for (const patch of [{ currency: 'EUR' }, { amount: -1 }, { date: '2026-02-30' }, { fromDate: row.date },
    { timeZone: 'local' }, { basis: 'inferred' }]) assert.equal(isSpendDay({ ...row, ...patch }), false);
});

test('credit uses the local day, even when hidden, with no spend from top-ups or parts', () => {
  const options = { timeZone: 'America/Los_Angeles' };
  const part = { ...credit, id: 'grant', partOf: credit.id };
  const first = '2026-12-10T20:00Z';
  const second = '2026-12-11T02:00Z';
  let h = record(emptyMeasureHistory(), first, [credit, part], options);
  const hidden = { ...account(second, [{ ...credit, amount: 20 }, part]), hidden: true };
  h = recordMeasureHistory(h, createUsageStatus([hidden]), { ...options, now: Date.parse(second) });
  assert.deepEqual(Object.keys(h.series.a), ['wallet']);
  assert.deepEqual(h.series.a.wallet.days, [{ date: '2026-12-10', at: second, amount: 20 }]);
  h = record(h, '2026-12-11T09:00Z', [{ ...credit, amount: -3.2 }], options);
  assert.equal(h.series.a.wallet.days.length, 2);
  assert.equal(h.series.a.wallet.days[1].amount, -3.2);
  assert.ok(isMeasureHistory(h));
  assert.doesNotMatch(JSON.stringify(h), /Private name|Wallet/);
  assert.deepEqual(removeMeasureAccount(h, 'a'), emptyMeasureHistory());
});

test('quota history has the same bytes with or without measures and spend parts are not stored', () => {
  const at = '2026-12-20T12:00Z';
  const now = Date.parse(at);
  const windows = [{ limitId: 'five', label: 'Five hours', usedPercent: 30 }];
  const status = (measures) => createUsageStatus([{ ...account(at, measures), windows }]);
  const extra = status([credit, spend, { ...spend, id: 'due', partOf: 'bill' }]);
  const quota = (input) => JSON.stringify(recordUsageHistory(emptyUsageHistory(), input, now));
  assert.equal(quota(extra), quota(status([])));
  const result = recordMeasureHistory(emptyMeasureHistory(), extra, { now });
  assert.deepEqual(Object.keys(result.series.a).sort(), ['bill', 'wallet']);
});

test('retains only the latest days and series, keeps absent accounts and treats prototype names as plain IDs', () => {
  let h = emptyMeasureHistory();
  const DAY = 86_400_000;
  const first = Date.parse('2026-12-01T12:00Z');
  for (let i = 0; i < 12; i++) {
    const now = first + i * DAY;
    const at = new Date(now).toISOString();
    const measures = Array.from({ length: 20 }, (_, n) => ({ ...credit, id: `m_${i}_${n}` }));
    const status = createUsageStatus([account(at, measures), account(at, [credit, { ...spend, amount: i }], '__proto__')]);
    h = recordMeasureHistory(h, status, { now, timeZone: 'UTC' });
  }
  assert.equal(Object.keys(h.series.a).length, 100);
  assert.equal(h.series.__proto__.wallet.days.length, HISTORY_MAX_AGE_MS / DAY);
  assert.equal(h.series.__proto__.bill.days.length, HISTORY_MAX_AGE_MS / DAY);
  assert.ok(isMeasureHistory(h));
  const now = first + 11 * DAY;
  assert.deepEqual(recordMeasureHistory(h, createUsageStatus([]), { now, timeZone: 'UTC' }), h);
  assert.deepEqual(recordMeasureHistory(h, createUsageStatus([]), { now: now + HISTORY_MAX_AGE_MS, timeZone: 'UTC' }), emptyMeasureHistory());
  const accounts = Array.from({ length: 50 }, (_, i) => account(new Date(now + 1).toISOString(), [credit], `a${i}`));
  const capped = recordMeasureHistory(h, createUsageStatus(accounts), { now: now + 1, timeZone: 'UTC' });
  assert.equal(Object.keys(capped.series).length, 50);
  assert.ok(isMeasureHistory(capped));
});

test('rejects broken, newer and oversized history before the host writes', () => {
  const h = read(emptyMeasureHistory(), '2026-12-10T12:00Z', 15);
  const bill = h.series.a.bill;
  const day = { date: '2026-12-10', amount: 5, basis: 'reported' };
  assert.ok(isMeasureHistory(emptyMeasureHistory()));
  assert.equal(isMeasureHistory({ ...h, schemaVersion: 2 }), false);
  assert.equal(isMeasureHistory({ ...h, series: { '../wrong': {} } }), false);
  for (const patch of [{ unit: 'EUR' }, { type: 'other' }, { timeZone: 'local' }, { base: undefined }, { last: {} },
    { last: { ...bill.last, amount: -1 } }, { days: [day, day] }, { days: [{ ...day, amount: null }] },
    { last: { ...bill.last, label: 'Unexpected data' } }, { days: [{ ...day, basis: 'calculated', amount: null }, day] },
    { days: Array.from({ length: 9 }, (_, index) => ({ ...day, date: `2026-12-1${index}` })) },
    { days: [{ ...day, fromDate: '2026-12-11' }] }, { days: [{ ...day, amount: -1 }] },
    { days: [{ ...day, date: '2026-11-31' }] }, { days: [{ ...day, basis: 'other' }] }]) {
    assert.equal(isMeasureHistory({ ...h, series: { a: { bill: { ...bill, ...patch } } } }), false, JSON.stringify(patch));
  }
  const many = (n, item) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`id-${i}`, item]));
  assert.equal(isMeasureHistory({ ...h, series: many(51, {}) }), false);
  assert.equal(isMeasureHistory({ ...h, series: { a: many(101, bill) } }), false);
});

test('late reported spend does not overwrite a day from a newer observation', async () => {
  const { createUsageStatus } = await import('../dist/index.js');
  const now = Date.parse('2026-12-06T12:00:00Z');
  const spend = { type: 'spend', id: 'spend', label: 'Spend', basis: 'provider-reported', unit: 'USD', amount: 12,
    periodStart: '2026-12-01', periodEnd: '2026-12-05' };
  const status = (at) => createUsageStatus([{ id: 'router', label: '', provider: 'openrouter',
    source: 'API', state: 'ok', observedAt: new Date(at).toISOString(), plan: null, errors: [], windows: [],
    resetCredits: null, measures: [spend] }], new Date(now));
  const reported = (amount) => ({ router: [{ measureId: spend.id, date: '2026-12-04', amount, currency: 'USD',
    timeZone: 'UTC', basis: 'reported' }] });
  const history = recordMeasureHistory(emptyMeasureHistory(), status(now), { now, spendDays: reported(12) });
  const late = recordMeasureHistory(history, status(now - 60_000), { now, spendDays: reported(4) });
  assert.equal(late.series.router.spend.days[0].amount, 12);
});
