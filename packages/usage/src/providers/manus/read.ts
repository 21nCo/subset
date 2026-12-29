import { isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { ErrorKind, KeyAdapter, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

const totalId = 'total_credits';
const creditParts = [
  ['free_credits', 'Free credits'],
  ['periodic_credits', 'Periodic credits'],
  ['addon_credits', 'Add-on credits'],
  ['event_credits', 'Event credits'],
  ['refresh_credits', 'Refresh credits'],
] as const;
const credit = { type: 'credit', unit: 'credits', basis: 'provider-reported', expiresAt: null } as const;
const entitlement = { type: 'entitlement', unit: 'credits', basis: 'provider-reported', remaining: null } as const;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const amount = (value: unknown): value is number => finite(value) && value >= 0;

function secondsTime(value: unknown): string | null | undefined {
  if (value === '0') return null;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return undefined;
  const date = new Date(Number(value) * 1000);
  if (!Number.isFinite(date.getTime())) return undefined;
  const time = date.toISOString();
  return isTime(time) ? time : undefined;
}

function failed(kind: ErrorKind, retryAfterMs: number | null = null): ReadPart {
  const message = kind === 'missing_key' ? 'The required variable is not set.'
    : kind === 'key_rejected' ? 'Manus refused this key.'
    : kind === 'no_permission' ? 'This key may not read Manus usage.'
    : kind === 'rate_limited' ? 'Manus asked Subset to wait.'
    : 'Could not read Manus usage.';
  return { callId: 'credits', measures: [], missing: [
    { measure: 'credit', reason: 'failed' }, { measure: 'entitlement', reason: 'failed' },
  ], error: { kind, message, retryAfterMs } };
}

const read: KeyAdapter['read'] = async (_account, ctx) => {
  const answer = await ctx.request('credits');
  if (!answer.ok) return { parts: [failed(answer.kind, answer.retryAfterMs)] };
  const { json } = answer;
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { parts: [failed('bad_answer')] };
  }
  const row = json as Record<string, unknown>;
  const measures: ReadPart['measures'] = [];
  const missing: NonNullable<ReadPart['missing']> = [];
  const total = row[totalId];
  if (finite(total)) {
    measures.push({ ...credit, id: totalId, label: 'Total credits', amount: total });
    for (const [id, label] of creditParts) {
      const value = row[id];
      if (finite(value)) measures.push({ ...credit, id, label, amount: value, partOf: totalId });
      else missing.push({ measure: 'credit', reason: 'unknown', note: `${label} unknown` });
    }
  } else missing.push({ measure: 'credit', reason: 'unknown' });

  const monthly = amount(row.pro_monthly_credits) ? row.pro_monthly_credits : undefined;
  const periodEnd = secondsTime(row.current_period_end);
  if (monthly !== undefined) {
    // The provider gives the end of the period, without promising a renewal.
    measures.push({ ...entitlement, id: 'pro_monthly_credits', label: 'Monthly Pro credits', included: monthly,
      renewsAt: null, ...(periodEnd ? { note: `Current period ends ${periodEnd.slice(0, 10)}` } : {}) });
  }
  if (monthly === undefined || periodEnd === undefined) {
    missing.push({ measure: 'entitlement', reason: 'unknown',
      note: monthly === undefined ? 'Monthly Pro credits unknown' : 'Current period end unknown' });
  }

  const refresh = amount(row.max_refresh_credits) ? row.max_refresh_credits : undefined;
  const nextRefresh = secondsTime(row.next_refresh_time);
  if (refresh !== undefined) {
    measures.push({ ...entitlement, id: 'max_refresh_credits', label: 'Refresh credit limit', included: refresh,
      renewsAt: nextRefresh ?? null });
  }
  if (refresh === undefined || nextRefresh === undefined) {
    missing.push({ measure: 'entitlement', reason: 'unknown',
      note: refresh === undefined ? 'Refresh credit limit unknown' : 'Next refresh time unknown' });
  }
  return { parts: [{ callId: 'credits', measures, missing }] };
};

export const adapter = keyAdapter(info, calls, 5 * 60_000, read);
