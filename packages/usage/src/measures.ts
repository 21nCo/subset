import type { UsageAccount } from './index.js';

const units = ['USD', 'credits', 'hours'] as const;
export type Unit = typeof units[number];
export type Basis = 'provider-reported' | 'calculated';
export interface Base {
  id: string;
  label: string;
  basis: Basis;
  asOf?: string | null;
  partOf?: string;
  note?: string;
}
export type Measure = Base & (
  | { type: 'credit'; unit: 'USD' | 'credits'; amount: number; expiresAt: string | null; expiryCovers?: 'all' | 'earliest' }
  | { type: 'spend'; unit: 'USD'; amount: number; periodStart: string | null; periodEnd: string | null }
  | { type: 'budget'; unit: 'USD'; limit: number | null; used: number | null; remaining: number | null;
      period: 'day' | 'week' | 'month' | 'billing' | 'none' | 'unknown'; resetsAt: string | null;
      covers: string; atLimit: 'stops' | 'message' | 'unknown' }
  | { type: 'entitlement'; unit: Unit; included: number | null; remaining: number | null;
      renewsAt: string | null; endsOn?: string | null }
);

const reasons = ['not_offered', 'none_set', 'plan_required', 'needs_second_key', 'needs_scope',
  'no_figure', 'no_permission', 'failed', 'other_currency', 'unknown'] as const;
export type MissingReason = typeof reasons[number];
export interface MissingMeasure {
  measure: 'quota' | Measure['type'];
  reason: MissingReason;
  optional?: boolean;
  note?: string;
}
const kinds = ['missing_key', 'key_rejected', 'no_permission', 'plan_required', 'wrong_scope',
  'rate_limited', 'provider_down', 'timeout', 'bad_answer', 'newer_version'] as const;
export type ErrorKind = typeof kinds[number];
export interface SpendDay {
  measureId: string;
  date: string;
  fromDate?: string;
  amount: number | null;
  currency: 'USD';
  timeZone: 'UTC' | 'America/Los_Angeles';
  basis: 'reported' | 'calculated';
}

export function missingMakesPartial(missing: MissingMeasure | readonly MissingMeasure[]): boolean {
  if ('reason' in missing) {
    return missing.reason === 'no_permission' ? !missing.optional
      : missing.reason === 'failed' || missing.reason === 'other_currency' || missing.reason === 'unknown';
  }
  return missing.some(missingMakesPartial);
}

export function cleanLabel(value: string): string {
  const cut = value.replace(/[\p{Cc}\u2028\u2029]/gu, '').slice(0, 80);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

export const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

// Date.parse alone also accepts a number as a month and rolls February 30 into March.
export const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40
  && isDay(value.slice(0, 10)) && (value.length === 10 || value[10] === 'T') && Number.isFinite(Date.parse(value));
const date = (value: unknown): value is string | null => value === null || isTime(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const label = (value: unknown) => typeof value === 'string' && value.length <= 80 && cleanLabel(value) === value;
const note = (value: unknown) => value === undefined || (typeof value === 'string' && value.length <= 160 && !/[\p{Cc}\u2028\u2029]/u.test(value));
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const remaining = (value: unknown) => value === null || Number.isFinite(value);
export const isMeasureId = (value: unknown): value is string => typeof value === 'string' && value.length > 0
  && value.length <= 160 && !/[\p{Cc}\u2028\u2029]/u.test(value);
export const isErrorKind = (value: unknown): value is ErrorKind => kinds.includes(value as ErrorKind);
const types = ['credit', 'spend', 'budget', 'entitlement'];
const isUnit = (value: unknown): value is Unit => units.includes(value as Unit);

export function hasNewMeasure(value: unknown): boolean {
  return record(value) && ((typeof value.type === 'string' && !types.includes(value.type))
    || (typeof value.measure === 'string' && value.measure !== 'quota' && !types.includes(value.measure))
    || (typeof value.unit === 'string' && !isUnit(value.unit)));
}

export function isMeasure(value: unknown): value is Measure {
  if (!record(value) || !isMeasureId(value.id) || !label(value.label) || !note(value.note)
    || (value.basis !== 'provider-reported' && value.basis !== 'calculated')
    || (value.asOf !== undefined && !date(value.asOf))
    || (value.partOf !== undefined && (!isMeasureId(value.partOf) || value.partOf === value.id))) return false;
  switch (value.type) {
    case 'credit':
      return (value.unit === 'USD' || value.unit === 'credits') && Number.isFinite(value.amount) && date(value.expiresAt)
        && (value.expiryCovers === undefined || value.expiryCovers === 'all' || value.expiryCovers === 'earliest');
    case 'spend':
      return value.unit === 'USD' && nonnegative(value.amount) && date(value.periodStart) && date(value.periodEnd)
        && (!value.periodStart || !value.periodEnd || Date.parse(value.periodStart) < Date.parse(value.periodEnd));
    case 'budget':
      return value.unit === 'USD' && (value.limit === null || nonnegative(value.limit))
        && (value.used === null || nonnegative(value.used)) && remaining(value.remaining)
        && (value.limit !== null || value.used !== null || value.remaining !== null)
        && typeof value.period === 'string' && ['day', 'week', 'month', 'billing', 'none', 'unknown'].includes(value.period)
        && date(value.resetsAt) && label(value.covers)
        && (value.atLimit === 'stops' || value.atLimit === 'message' || value.atLimit === 'unknown');
    case 'entitlement':
      return isUnit(value.unit) && (value.included === null || nonnegative(value.included)) && remaining(value.remaining)
        && (value.included !== null || value.remaining !== null) && date(value.renewsAt)
        && (value.endsOn === undefined || value.endsOn === null || isDay(value.endsOn));
    default: return false;
  }
}

export function isMeasures(value: unknown): value is Measure[] {
  if (!Array.isArray(value) || value.length > 30) return false;
  const ids = new Set<string>();
  for (const measure of value) {
    if (!isMeasure(measure) || ids.has(measure.id)) return false;
    ids.add(measure.id);
  }
  return value.every((measure) => !measure.partOf || ids.has(measure.partOf));
}

export function isMissingMeasure(value: unknown): value is MissingMeasure {
  return record(value) && typeof value.measure === 'string' && (value.measure === 'quota' || types.includes(value.measure))
    && reasons.includes(value.reason as MissingReason) && (value.optional === undefined || typeof value.optional === 'boolean')
    && note(value.note);
}

export function isSpendDay(value: unknown): value is SpendDay {
  return record(value) && isMeasureId(value.measureId) && isDay(value.date)
    && (value.fromDate === undefined || (isDay(value.fromDate) && value.fromDate < value.date))
    && (nonnegative(value.amount) || (value.amount === null && value.basis === 'reported'))
    && value.currency === 'USD' && (value.timeZone === 'UTC' || value.timeZone === 'America/Los_Angeles')
    && (value.basis === 'reported' || value.basis === 'calculated');
}

// Optional balances can change position. Keep stable IDs without copying labels into history.
const balanceIds = new Map([
  ['Extra usage balance', 'extra'], ['Credits', 'credits'], ['Credits remaining', 'remaining'],
  ['Amp Free left today', 'free'], ['Bonus usage', 'bonus'], ['On-demand spend', 'on-demand'], ['Team pooled spend', 'pooled'],
]);

/** Older providers still write spend and balances. */
export function measuresOf(account: Pick<UsageAccount, 'measures' | 'spend' | 'balances'> & Partial<Pick<UsageAccount, 'provider'>>): Measure[] {
  if (account.measures) return account.measures;
  const measures: Measure[] = [];
  const { spend, balances } = account;
  const basis = 'provider-reported';
  if (spend) {
    const label = spend.label ?? 'On-demand spend';
    const { periodStart, periodEnd, used, limit, includedUsed } = spend;
    if (used !== null && !(account.provider === 'cursor-local' && label === 'Included usage')) measures.push({ id: 'spend', label, basis, type: 'spend', unit: 'USD', amount: used, periodStart, periodEnd });
    if (limit !== null || (used !== null && account.provider === 'cursor-local' && label === 'Included usage')) measures.push({ id: 'budget', label, basis, type: 'budget', unit: 'USD', limit, used, remaining: null,
      period: 'unknown', resetsAt: periodEnd, covers: label, atLimit: 'unknown' });
    if (includedUsed !== null) {
      const included = { id: 'included', label: 'Included usage', basis: 'calculated', unit: 'USD' } as const;
      if (account.provider === 'cursor-local') measures.push({ ...included, type: 'budget', limit: null, used: includedUsed,
        remaining: null, period: 'billing', resetsAt: periodEnd, covers: included.label, atLimit: 'unknown' });
      else measures.push({ ...included, type: 'spend', amount: includedUsed, periodStart, periodEnd });
    }
  }
  for (const [index, balance] of (balances ?? []).entries()) {
    if (balance.note === 'Unlimited') continue;
    const { label, amount, currency, note } = balance;
    const base = { id: `balance:${balanceIds.get(label) ?? index}`, label, basis, ...(note ? { note } : {}) } as const;
    if (balance.kind === 'provider-reported-amount' && currency === 'USD') {
      measures.push({ ...base, type: 'spend', unit: currency, amount, periodStart: null, periodEnd: null });
    } else {
      const part = label === 'Amp Free left today' && balances?.some((item) => item.label === 'Credits remaining' && item.note === 'Includes Amp Free');
      measures.push({ ...base, type: 'credit', unit: currency, amount, expiresAt: null,
        ...(part ? { partOf: 'balance:remaining' } : {}) });
    }
  }
  return measures;
}

type Omission = { accountId: string; reason: 'hidden' | 'sameAs' | 'unknown_period' | 'no_spend' | 'partOf' };

/** Count a login once, using its first visible copy if the original is hidden. */
export function sumSpend(accounts: readonly UsageAccount[]): { total: number; leftOut: Omission[] } {
  const hidden = new Set(accounts.filter((account) => account.hidden).map((account) => account.id));
  const counted = new Set<string>();
  const leftOut: Omission[] = [];
  let total = 0;
  for (const account of accounts) {
    const { id, sameAs } = account;
    const omit = (reason: Omission['reason']) => leftOut.push({ accountId: id, reason });
    if (account.hidden) { omit('hidden'); continue; }
    if (sameAs && (!hidden.has(sameAs) || counted.has(sameAs))) { omit('sameAs'); continue; }
    counted.add(sameAs ?? id);
    const amounts = measuresOf(account).filter((measure) => measure.type === 'spend');
    const whole = amounts.filter((measure) => !measure.partOf);
    const known = whole.filter((measure) => measure.unit === 'USD' && measure.periodStart && measure.periodEnd);
    if (!known.length) omit(whole.length ? 'unknown_period' : amounts.length ? 'partOf' : 'no_spend');
    for (const spend of known) total += spend.amount;
  }
  return { total, leftOut };
}
