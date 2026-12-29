import type { UsageStatus } from './index.js';
import { HISTORY_MAX_AGE_MS } from './history.js';
import { isDay, isMeasureId, isSpendDay, isTime, measuresOf, type SpendDay } from './measures.js';

export interface MeasureHistory {
  schemaVersion: 1;
  localSignInHistoryHidden?: boolean;
  series: Record<string, Record<string, MeasureSeries>>;
}
export type MeasureSeries = CreditSeries | SpendSeries;
export interface CreditSeries {
  type: 'credit';
  unit: 'USD' | 'credits';
  days: Array<{ date: string; at: string; amount: number }>;
}
export interface Reading { at: string; date: string; amount: number | null; periodStart: string | null }
export interface SpendSeries {
  type: 'spend';
  unit: 'USD';
  timeZone: SpendDay['timeZone'];
  base: Reading | null;
  last: Reading | null;
  days: Array<{ date: string; fromDate?: string; amount: number | null; basis: SpendDay['basis'] }>;
}

const DAY = 86_400_000;
const MAX_DAYS = HISTORY_MAX_AGE_MS / DAY;
const MAX_ACCOUNTS = 50;
const MAX_SERIES = 100;
export const emptyMeasureHistory = (): MeasureHistory => ({ schemaVersion: 1, series: {} });

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: object, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));
const amount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const reading = (value: unknown): value is Reading | null => value === null || (record(value)
  && only(value, ['at', 'date', 'amount', 'periodStart'])
  && isTime(value.at) && isDay(value.date) && (value.amount === null || amount(value.amount)) && (value.periodStart === null || isTime(value.periodStart)));

function isSeries(value: unknown): value is MeasureSeries {
  if (!record(value) || !Array.isArray(value.days) || value.days.length > MAX_DAYS) return false;
  if (value.type === 'credit') {
    if ((value.unit !== 'USD' && value.unit !== 'credits') || !only(value, ['type', 'unit', 'days'])) return false;
  } else if (value.type !== 'spend' || value.unit !== 'USD'
    || !only(value, ['type', 'unit', 'timeZone', 'base', 'last', 'days'])
    || (value.timeZone !== 'UTC' && value.timeZone !== 'America/Los_Angeles')
    || !reading(value.base) || !reading(value.last)
    || (value.base && (!value.last || value.base.date > value.last.date || Date.parse(value.base.at) > Date.parse(value.last.at)))) return false;
  let previous = '';
  let basis: unknown;
  for (const day of value.days) {
    if (!record(day) || !isDay(day.date) || day.date <= previous) return false;
    previous = day.date;
    if (value.type === 'credit') {
      if (!only(day, ['date', 'at', 'amount']) || !isTime(day.at) || !Number.isFinite(day.amount)) return false;
    } else {
      if (!only(day, ['date', 'fromDate', 'amount', 'basis'])) return false;
      if (day.fromDate !== undefined && (!isDay(day.fromDate) || day.fromDate >= day.date)) return false;
      if (day.basis !== 'reported' && day.basis !== 'calculated') return false;
      if (basis && basis !== day.basis) return false;
      basis = day.basis;
      if (!amount(day.amount) && !(day.amount === null && basis === 'calculated')) return false;
    }
  }
  return true;
}

export function isMeasureHistory(value: unknown): value is MeasureHistory {
  if (!record(value) || value.schemaVersion !== 1 || !record(value.series) || !only(value, ['schemaVersion', 'series', 'localSignInHistoryHidden'])
    || (value.localSignInHistoryHidden !== undefined && typeof value.localSignInHistoryHidden !== 'boolean')) return false;
  const accounts = Object.entries(value.series);
  return accounts.length <= MAX_ACCOUNTS && accounts.every(([id, series]) => /^[a-zA-Z0-9_-]{1,64}$/.test(id)
    && record(series) && Object.keys(series).length <= MAX_SERIES
    && Object.entries(series).every(([key, entry]) => isMeasureId(key) && isSeries(entry)));
}

const shiftDay = (day: string, offset: number) => new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);
const byDate = (a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date);

function replaceDay<T extends { date: string }>(days: T[], day: T): T[] {
  return [...days.filter((old) => old.date !== day.date), day].sort(byDate).slice(-MAX_DAYS);
}

// Even after all reported days age out, an empty report never becomes a calculated zero.
const reportedZones = new Map<string, SpendDay['timeZone']>([['openrouter', 'UTC'], ['vercel', 'America/Los_Angeles']]);

function recordSpend(series: SpendSeries, next: Reading, reported: boolean, provider: string): void {
  const last = series.last;
  if (last && Date.parse(next.at) <= Date.parse(last.at)) return;
  if (last && next.date > last.date) series.base = last;
  series.last = next;
  const base = series.base;
  if (reported || last?.amount == null || base?.amount == null || next.amount === null) return;

  // Only DigitalOcean promises a UTC calendar month without giving a period.
  const startOf = (point: Reading) => point.periodStart ?? (provider === 'digitalocean' ? `${point.date.slice(0, 7)}-01` : null);
  const start = startOf(next);
  const baseStart = startOf(base);
  const lastStart = startOf(last);
  const reset = start !== null && baseStart !== null && Date.parse(start) > Date.parse(baseStart);
  const { date } = next;
  const fromDate = reset ? new Date(start).toISOString().slice(0, 10) : shiftDay(base.date, 1);
  const changed = start && lastStart && Date.parse(start) > Date.parse(lastStart);
  const correction = (!changed && next.amount < last.amount) || (!reset && next.amount < base.amount);
  // Once corrected we cannot recover the day's true spend even if a later read goes up.
  const unknown = correction || (!reset && base.date === date);
  if (correction) series.base = next;
  series.days = replaceDay(series.days, {
    date, ...(!unknown && fromDate < date ? { fromDate } : {}),
    amount: unknown ? null : reset ? next.amount : next.amount - base.amount, basis: 'calculated',
  });
}

interface Options { spendDays?: Record<string, SpendDay[]>; now?: number; timeZone?: string }

/** Pure update for usage-measures.json. Never infer spend from changes in a credit balance. */
export function recordMeasureHistory(history: MeasureHistory, status: UsageStatus,
  { spendDays = {}, now = Date.now(), timeZone }: Options = {}): MeasureHistory {
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const pacific = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayOf = (ms: number, zone?: SpendSeries['timeZone']) => zone === 'UTC' ? new Date(ms).toISOString().slice(0, 10)
    : (zone ? pacific : local).format(ms);
  const range = (zone?: SpendSeries['timeZone']) => {
    const today = dayOf(now, zone);
    const first = shiftDay(today, 1 - MAX_DAYS);
    return (day: { date: string }) => day.date >= first && day.date <= today;
  };
  const localDay = range();
  const inRange = { UTC: range('UTC'), 'America/Los_Angeles': range('America/Los_Angeles') };
  const series: MeasureHistory['series'] = Object.create(null);
  for (const [id, entries] of Object.entries(history.series)) {
    const kept: Record<string, MeasureSeries> = Object.create(null);
    for (const [key, entry] of Object.entries(entries)) {
      if (entry.type === 'credit') {
        const days = entry.days.filter((day) => localDay(day) && Date.parse(day.at) <= now);
        if (days.length) kept[key] = { ...entry, days };
      } else {
        const recent = inRange[entry.timeZone];
        const retain = (point: Reading | null) => point && recent(point) && Date.parse(point.at) <= now ? point : null;
        const days = entry.days.filter(recent);
        const last = retain(entry.last);
        if (last || days.length) kept[key] = { ...entry, days, last, base: last && retain(entry.base) };
      }
    }
    series[id] = kept;
  }
  for (const account of status.accounts) {
    const entries: Record<string, MeasureSeries> = series[account.id] ??= Object.create(null);
    const reports = Object.hasOwn(spendDays, account.id) ? spendDays[account.id] : [];
    const reported = reports.filter((day) => isSpendDay(day) && day.basis === 'reported');
    const providerZone = reportedZones.get(account.provider);
    const updates = new Map(measuresOf(account).map((measure): [string, typeof measure | undefined] => [measure.id, measure]));
    for (const { measureId } of reported) if (!updates.has(measureId)) updates.set(measureId, undefined);
    for (const [id, measure] of updates) {
      if (measure && (measure.partOf || (measure.type !== 'credit' && measure.type !== 'spend'))) continue;
      const previous = entries[id];
      const at = measure?.asOf ?? account.observedAt;
      const ms = at ? Date.parse(at) : NaN;
      if (measure?.type === 'credit') {
        const { amount, unit } = measure;
        if (!at || !Number.isFinite(ms) || ms > now) continue;
        const point = { at, date: dayOf(ms), amount };
        const days = previous?.type === 'credit' && previous.unit === unit ? previous.days : [];
        const latest = days.at(-1);
        if (!localDay(point) || (latest && ms <= Date.parse(latest.at))) continue;
        entries[id] = { type: 'credit', unit, days: replaceDay(days, point) };
        continue;
      }

      const rows = reported.filter((day) => day.measureId === id);
      const prior = previous?.type === 'spend' ? previous : undefined;
      const zone = providerZone ?? rows[0]?.timeZone ?? prior?.timeZone ?? 'UTC';
      const recent = inRange[zone];
      const spend: SpendSeries = prior?.timeZone === zone ? prior
        : { type: 'spend', unit: 'USD', timeZone: zone, base: null, last: null, days: [] };
      const point = at && Number.isFinite(ms) && ms <= now
        ? { at, date: dayOf(ms, zone), amount: measure?.amount ?? null, periodStart: measure?.periodStart ?? null } : null;
      const reportsDays = !!providerZone || rows.length > 0 || spend.days[0]?.basis === 'reported';
      if (reportsDays) {
        spend.days = spend.days.filter((day) => day.basis === 'reported');
        for (const row of point && (!spend.last || ms >= Date.parse(spend.last.at)) ? rows : []) {
          if (row.timeZone !== zone || !recent(row)) continue;
          const { date, amount, fromDate } = row;
          spend.days = amount === null ? spend.days.filter((day) => day.date !== date)
            : replaceDay(spend.days, { date, amount, ...(fromDate ? { fromDate } : {}), basis: 'reported' });
        }
      }
      if (point && recent(point)) recordSpend(spend, point, reportsDays, account.provider);
      if (spend.last || spend.days.length) entries[id] = spend;
    }
  }

  const latest = (entry: MeasureSeries) => entry.type === 'credit' ? Date.parse(entry.days.at(-1)!.at)
    : Math.max(entry.last ? Date.parse(entry.last.at) : 0, Date.parse(entry.days.at(-1)?.date ?? '1970-01-01'));
  const accounts = Object.entries(series).map(([id, entries]) => {
    const ordered = Object.entries(entries).sort((a, b) => latest(b[1]) - latest(a[1])).slice(0, MAX_SERIES);
    return { id, entries: Object.fromEntries(ordered), at: ordered.length ? latest(ordered[0][1]) : null };
  }).filter((item) => item.at !== null).sort((a, b) => b.at! - a.at!).slice(0, MAX_ACCOUNTS);
  return { schemaVersion: 1, series: Object.fromEntries(accounts.map(({ id, entries }) => [id, entries])) };
}

export function removeMeasureAccount(history: MeasureHistory, accountId: string): MeasureHistory {
  const { [accountId]: _removed, ...series } = history.series;
  return { schemaVersion: 1, series };
}
