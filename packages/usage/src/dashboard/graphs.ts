import type { UsageProvider } from '../index.js';
import type { MeasureSeries } from '../measure-history.js';
import type { Measure } from '../measures.js';
import { amount, balance, dateIn, DAY, provider, spendZone, type Account, type GraphDay, type Unit } from './model.js';

const calendar = (timeZone?: string) => new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone });
const local = calendar(), pacific = calendar('America/Los_Angeles');
const short = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const dayLabel = (date: string) => short.format(Date.parse(date));
export const dayName = (index: number, length: number) => dateIn(index + 1 - length);

/** Calendar arithmetic in the series' time zone, including across clock changes. */
export function graphDays(series: MeasureSeries | undefined, measure: Extract<Measure, { type: 'credit' | 'spend' }>,
  service: UsageProvider, now: number): GraphDay[] {
  const credit = measure.type === 'credit';
  const spend = series?.type === 'spend' ? series : undefined;
  const timeZone = credit ? 'local' : spend?.timeZone ?? spendZone(service);
  const today = timeZone === 'local' ? local.format(now) : timeZone === 'UTC' ? new Date(now).toISOString().slice(0, 10) : pacific.format(now);
  const basis = (credit ? measure.basis === 'provider-reported' : provider(service).reportsDays) ? 'reported' : 'calculated';
  return Array.from({ length: 8 }, (_, index): GraphDay => {
    const date = new Date(Date.parse(today) + (index - 7) * DAY).toISOString().slice(0, 10);
    const entry = series?.type === measure.type && series.unit === measure.unit
      ? series.days.find((item) => item.date === date && (!('at' in item) || Date.parse(item.at) <= now)) : undefined;
    return { date, timeZone, basis, today: index === 7, amount: null, ...entry };
  });
}

export function dayText(day: GraphDay, unit: Unit = 'USD'): string {
  const when = day.fromDate ? `from ${dayLabel(day.fromDate)} to ${dayLabel(day.date)}` : dayLabel(day.date);
  const value = day.amount === null ? 'no reading' : day.timeZone === 'local' && unit !== 'hours' ? balance({ amount: day.amount, unit }) : amount(day.amount, unit);
  return [when, value, day.amount !== null && day.basis, day.timeZone === 'local' ? 'local time' : day.timeZone,
    day.today && 'today so far'].filter(Boolean).join(' · ');
}
export const graphText = (days: GraphDay[], unit: Unit = 'USD') => days.map((day) => dayText(day, unit)).join('. ');
export const calculated = (account: Account) => (account.spend?.days?.find((day) => day.amount !== null)?.basis
  ?? (provider(account.provider).reportsDays ? 'reported' : 'calculated')) === 'calculated';

export function starts(past: Array<number | null>, bars: boolean): string {
  if (past.filter((value) => value !== null).length >= (bars ? 1 : 2)) return '';
  return !bars && past.at(-1) === null ? 'The graph starts with the next readings' : 'The graph starts tomorrow';
}
export const lastKnown = (past: Array<number | null>, end = past.length) => {
  for (let index = end - 1; index >= 0; index--) if (past[index] !== null) return index;
  return -1;
};
// A gap alone cannot tell a multi-day reading from a new period or a correction.
export const daysHeld = (past: Array<number | null>, index: number, days?: GraphDay[]) => {
  if (!days) { const before = lastKnown(past, index); return before < 0 ? 1 : index - before; }
  const day = days[index];
  return day?.fromDate ? 1 + (Date.parse(day.date) - Date.parse(day.fromDate)) / DAY : 1;
};
const list = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];

export function graphNote(accounts: Account[], includeSpendDetails = true): string {
  const out: string[] = [];
  const gaps = new Set<string>(), notes = new Set<string>();
  for (const account of accounts) {
    for (const figure of [...account.credits ?? [], ...account.spends ?? []]) {
      const { past, days } = figure;
      const bars = 'periodStart' in figure;
      if (!days || !past || starts(past, bars)) continue;
      const first = past.findIndex((value) => value !== null), last = lastKnown(past);
      const up: string[] = [];
      for (const [i, day] of days.entries()) {
        if (day.amount === null) {
          const covered = bars && days.some((entry) => entry.fromDate && entry.fromDate <= day.date && day.date < entry.date);
          if (!covered && i > first && i < last) gaps.add(day.date);
          continue;
        }
        if (bars) {
          if (!includeSpendDetails) continue;
          notes.add(`Spend by day is ${day.basis} (${day.timeZone}).`);
          if (day.today) notes.add('The lighter bar is today so far.');
          if (day.fromDate) notes.add(`${dayText(day)}.`);
        } else if (i && past[i - 1] !== null && day.amount > past[i - 1]!) up.push(dayLabel(day.date));
      }
      if (up.length) out.push(`${accounts.length > 1 ? `${account.name}’s balance` : 'The balance'} went up on ${list(up)}.`);
    }
  }
  if (gaps.size) notes.add(`Subset had no reading on ${list([...gaps].sort().map(dayLabel))}, so ${gaps.size > 1 ? 'those days are' : 'that day is'} left open.`);
  return [...notes, ...out].join(' ');
}
