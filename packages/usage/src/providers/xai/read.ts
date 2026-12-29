import { cleanLabel, isDay } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { Answer, ErrorKind, KeyAdapter, Measure, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

const spendId = 'invoice';
const money = { unit: 'USD', basis: 'provider-reported' } as const;
const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function dollars(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[+-]?\d+(?:\.\d+)?$/.test(value)) return null;
  const cents = Number(value);
  return Math.abs(cents) <= Number.MAX_SAFE_INTEGER ? cents / 100 || 0 : null;
}

function monthPeriod(cycle: unknown) {
  const { year, month } = record(cycle) ?? {};
  const value = typeof cycle === 'string' ? cycle
    : typeof year === 'number' && typeof month === 'number' && Number.isInteger(year) && Number.isInteger(month)
      ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}` : '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  const periodStart = `${value}-01`;
  const end = new Date(periodStart);
  end.setUTCMonth(end.getUTCMonth() + 1);
  // The next month's first instant is the exclusive end of this calendar month.
  const periodEnd = end.toISOString().slice(0, 10);
  return isDay(periodEnd) ? { periodStart, periodEnd } : null;
}

function balance(row: Record<string, unknown>): Measure[] {
  const amount = dollars(record(row.total)?.val);
  return amount === null ? [] : [
    { ...money, id: 'balance', type: 'credit', label: 'Prepaid credit', amount: -amount || 0, expiresAt: null },
  ];
}

function invoice(row: Record<string, unknown>): Measure[] {
  const amount = dollars(record(record(row.coreInvoice)?.totalWithCorr)?.val);
  const period = monthPeriod(row.billingCycle);
  if (!period || amount === null || amount < 0) return [];
  const base = { ...money, ...period, type: 'spend' } as const;
  const measures: Measure[] = [{ ...base, id: spendId, amount,
    label: cleanLabel(`Invoice for ${monthLabel.format(new Date(period.periodStart))}`) }];
  const prepaid = dollars(record(row.prepaidCreditsUsed)?.val);
  if (prepaid !== null && prepaid >= 0) {
    measures.push({ ...base, id: 'prepaid-credits-used', label: 'Paid from prepaid credit', amount: prepaid, partOf: spendId });
  }
  return measures;
}

function limits(row: Record<string, unknown>): Measure[] {
  const value = row.effectiveSl;
  const limit = dollars(typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value);
  return limit === null || limit < 0 ? [] : [
    { ...money, id: 'spending-limit', type: 'budget', label: 'Spending limit', limit, used: null, remaining: null,
      period: 'month', resetsAt: null, covers: 'Team postpaid spend', atLimit: 'stops' },
  ];
}

const messages: Partial<Record<ErrorKind, string>> = {
  missing_key: 'The xAI management key variable is not set.',
  key_rejected: 'xAI refused this management key.',
  no_permission: 'This management key may not read xAI billing data.',
  wrong_scope: 'Check the xAI team ID.',
  rate_limited: 'xAI asked Subset to wait.',
};

function readPart(callId: string, measure: Measure['type'], answer: Answer,
  parse: (row: Record<string, unknown>) => Measure[]): ReadPart {
  const row = answer.ok ? record(answer.json) : undefined;
  if (!row) {
    const { kind, retryAfterMs } = answer.ok ? { kind: 'bad_answer' as const, retryAfterMs: null } : answer;
    const message = messages[kind] ?? `Could not read xAI ${callId}.`;
    return { callId, measures: [], missing: [{ measure, reason: 'failed' }], error: { kind, message, retryAfterMs } };
  }
  const measures = parse(row);
  const part: ReadPart = { callId, measures };
  if (!measures.length) part.missing = [{ measure, reason: 'unknown' }];
  else if (callId === 'invoice' && measures.length === 1) {
    part.missing = [{ measure, reason: 'unknown', note: 'Prepaid credit used was not reported.' }];
  }
  return part;
}

const read: KeyAdapter['read'] = async (_account, ctx) => ({ parts: [
  readPart('balance', 'credit', await ctx.request('balance'), balance),
  readPart('invoice', 'spend', await ctx.request('invoice'), invoice),
  readPart('limits', 'budget', await ctx.request('limits'), limits),
] });

export const adapter = keyAdapter(info, calls, 15 * 60_000, read);
