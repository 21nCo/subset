/** What an account's trend shows: today's 48-hour quota chart, and the same chart for a balance or for spend by day. */
import { clipSeries, DEFAULT_TREND_RANGE, historyResets, TREND_RANGES, trendRange, trendReady, trendSpanText, type TrendRangeId } from '../present.js';
import { graphText, starts } from './graphs.js'; import { clock, DAY, quotasIn, shortLabel, type Account, type Credit, type Spend, type GraphDay, type Unit } from './model.js';

export type Point = [time: number, value: number | null];
export interface Trend { /** How the days were obtained, and whose days they are, where there is room to say it. */ source?: string; days?: GraphDay[]; text?: string; kind: 'percent' | 'line' | 'bars'; label: string; series: Array<{ name: string; points: Point[]; /** The points as drawn, when that is more than the readings. */ line?: Array<Point | { value: Point; symbol: 'none' }> }>; start: number; end: number; unit: Unit | '%'; marks: Array<{ at: number; text: string }>; }
export { DEFAULT_TREND_RANGE, TREND_RANGES, type TrendRangeId };
const instant = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Every quota with three readings across half an hour, up to four, as one line each. */
export function quotaTrend(account: Account, id: TrendRangeId, percent: 'used' | 'left', group?: string, end = clock.now): Trend | null {
  const range = trendRange(id);
  const series = quotasIn(account, group).flatMap((window) => { const { points, observed } = clipSeries(window.past ?? [], end, range.ms); return trendReady(observed) ? [{ name: shortLabel(window), used: points }] : []; }).slice(0, 4);
  if (!series.length) return null;
  const start = Math.min(...series.map((item) => item.used[0][0])); const marks = [...new Set(series.flatMap((item) => historyResets(item.used)))].sort((a, b) => a - b).map((at, index, all) => ({ at, text: index === all.length - 1 ? 'Reset' : '' }));
  const lines = series.map(({ name, used }) => {
    const points = used.map(([time, value]): Point => [time, percent === 'used' ? value : Math.round((100 - value) * 100) / 100]);
    // A quota comes back at once. The last reading is held until the first one after it, so missing readings draw no slow climb.
    const line = points.flatMap((point, index) => index && used[index][1] < used[index - 1][1]
      ? [{ value: [point[0] - 1, points[index - 1][1]] as Point, symbol: 'none' as const }, point] : [point]);
    return { name, points, line };
  });
  return { kind: 'percent', unit: '%', start, end, marks, label: `Trend · last ${trendSpanText(start, end, range)} · ${percent}`,
    series: lines, get text() { return lines.map(({ name, points }) => `${name}: ${points.map(([at, value]) =>
      `${instant.format(at)} ${value}% ${percent}`).join(', ')}`).join('. '); } };
}
// The chart labels a time axis in local days. Plot local noon of the provider's calendar date.
function moneyTrend(figure: Spend | Credit | undefined): Trend | null {
  if (!figure?.days || !figure.past) return null;
  const bars = 'periodStart' in figure;
  const { days, past, label } = figure;
  if (starts(past, bars)) return null;
  const unit = 'unit' in figure ? figure.unit : 'USD';
  const points = days.map((day): Point => [new Date(day.date + 'T12:00:00').getTime(), day.amount]);
  const first = days.find((day) => day.amount !== null)!;
  const marks = bars ? [] : points.flatMap(([at, value], index) => {
    const before = index ? points[index - 1][1] : null;
    return value !== null && before !== null && value > before ? [{ at, text: 'Top-up' }] : [];
  });
  return { kind: bars ? 'bars' : 'line', unit, days, text: graphText(days, unit), ...(bars ? { source: `${first.basis === 'calculated' ? 'Calculated' : 'Reported'} by day, days in ${first.timeZone === 'UTC' ? 'UTC' : 'Los Angeles time (America/Los_Angeles)'}.` } : {}),
    label: bars ? `Spend by day · last 8 days${first.basis === 'calculated' ? ' · calculated' : ''}` : `${label} · last 8 days`,
    series: [{ name: label, points }], start: points[0][0] - DAY / 2, end: points.at(-1)![0] + DAY / 2, marks };
}

export const balanceTrend = (account: Account, index = 0) => moneyTrend(account.credits?.[index]);
export const spendTrend = (account: Account, index = 0) => moneyTrend(account.spends?.[index]);
export const moneyTrends = (account: Account) => [...account.credits ?? [], ...account.spends ?? []]
  .map(moneyTrend).filter((trend) => trend !== null);
/** The one chart a card has room for: quotas for a coding pass, money for the rest. */
export const cardTrend = (account: Account, coding: boolean, percent: 'used' | 'left', group?: string): Trend | null => coding ? quotaTrend(account, DEFAULT_TREND_RANGE, percent, group) ?? balanceTrend(account) ?? spendTrend(account) : balanceTrend(account) ?? spendTrend(account) ?? quotaTrend(account, DEFAULT_TREND_RANGE, percent);
/** Says when a chart comes, for an account whose money was read too few times. */
export const trendLater = (account: Account): string => { const line = account.credits?.[0]?.past; const bars = account.spend?.past; return line ? starts(line, false) : bars ? starts(bars, true) : ''; };
