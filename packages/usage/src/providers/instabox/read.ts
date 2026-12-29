import { isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { ErrorKind, KeyAdapter, MissingMeasure, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

const measureKinds = ['credit', 'spend', 'entitlement', 'budget'] as const;
const reported = { unit: 'USD', basis: 'provider-reported' } as const;
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function failed(kind: ErrorKind, retryAfterMs: number | null = null): ReadPart {
  const message = kind === 'missing_key' ? 'The required variable is not set.'
    : kind === 'key_rejected' ? 'Instabox refused this key.' : 'Could not read Instabox usage.';
  return { callId: 'usage', measures: [], missing: measureKinds.map((measure) => ({ measure, reason: 'failed' })),
    error: { kind, message, retryAfterMs } };
}

function usage(json: unknown): ReadPart {
  const row = record(json);
  if (!row) return failed('bad_answer');
  const cost = record(row.cost);
  if (!cost) return { callId: 'usage', measures: [], missing: measureKinds.map((measure) => ({ measure, reason: 'unknown' })) };

  const { creditsUSD, creditsExpireAt, costUSD, periodStart, periodEnd, ratedUntil, allowanceUSD, creditRemainingUSD, remainingUSD } = cost;
  const measures: ReadPart['measures'] = [];
  const missing: MissingMeasure[] = [];
  if (finite(creditsUSD) && (creditsExpireAt == null || isTime(creditsExpireAt))) {
    const expiry = isTime(creditsExpireAt) ? { expiresAt: creditsExpireAt, expiryCovers: 'earliest' as const } : { expiresAt: null };
    measures.push({ ...reported, id: 'credit', label: 'Credits', type: 'credit', amount: creditsUSD, ...expiry });
  } else {
    missing.push({ measure: 'credit', reason: 'unknown' });
  }
  if (finite(costUSD) && costUSD >= 0 && isTime(periodStart) && isTime(periodEnd) && Date.parse(periodStart) < Date.parse(periodEnd)
    && (ratedUntil == null || isTime(ratedUntil))) {
    measures.push({ ...reported, id: 'spend', label: 'Spend', type: 'spend', amount: costUSD, periodStart, periodEnd,
      ...(isTime(ratedUntil) ? { asOf: ratedUntil } : {}) });
  } else {
    missing.push({ measure: 'spend', reason: 'unknown' });
  }
  if (finite(allowanceUSD) && allowanceUSD >= 0 && finite(creditRemainingUSD)) {
    measures.push({ ...reported, id: 'plan', label: 'Included usage', type: 'entitlement',
      included: allowanceUSD, remaining: creditRemainingUSD, renewsAt: null });
  } else {
    missing.push({ measure: 'entitlement', reason: 'unknown' });
  }

  const blocked = Object.hasOwn(cost, 'spendLimit');
  if (finite(remainingUSD) && remainingUSD > 0) {
    measures.push({ ...reported, id: 'budget', label: 'Budget', type: 'budget', limit: null, used: null,
      remaining: remainingUSD, period: 'unknown', resetsAt: null, covers: 'Organization', atLimit: 'stops' });
  } else if (remainingUSD !== 0) {
    missing.push({ measure: 'budget', reason: 'unknown' });
  } else if (!blocked) {
    missing.push({ measure: 'budget', reason: 'no_figure', note: 'no limit set' });
  }
  return { callId: 'usage', measures, missing, ...(blocked ? { blocked } : {}) };
}

const read: KeyAdapter['read'] = async (_account, ctx) => {
  const answer = await ctx.request('usage');
  return { parts: [answer.ok ? usage(answer.json) : failed(answer.kind, answer.retryAfterMs)] };
};

export const adapter = keyAdapter(info, calls, 10 * 60_000, read);
