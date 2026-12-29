import { isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { ErrorKind, KeyAdapter, MissingMeasure, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

const basis = 'provider-reported';
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function failed(callId: 'limits' | 'spend', kind: ErrorKind, retryAfterMs: number | null = null): ReadPart {
  const measures: MissingMeasure['measure'][] = callId === 'limits' ? ['credit', 'entitlement'] : ['spend'];
  const message = kind === 'missing_key' ? 'The required variable is not set.'
    : kind === 'key_rejected' ? 'boat.dev refused this key.'
    : kind === 'wrong_scope' ? 'Check the boat.dev organization ID.'
    : callId === 'limits' ? 'Could not read boat.dev limits.' : 'Could not read boat.dev spend.';
  return { callId, measures: [], missing: measures.map((measure) => ({ measure, reason: 'failed' })),
    error: { kind, message, retryAfterMs } };
}

function limits(json: unknown): ReadPart {
  const row = record(json);
  if (!row) return failed('limits', 'bad_answer');
  const measures: ReadPart['measures'] = [];
  const missing: MissingMeasure[] = [];
  const balance = record(row.wallet)?.balanceDollars;
  if (finite(balance)) {
    measures.push({ id: 'credit', label: 'Wallet', type: 'credit', basis, unit: 'USD', amount: balance, expiresAt: null });
  } else if (row.wallet === null) {
    missing.push({ measure: 'credit', reason: 'no_figure', note: 'unlimited account, no wallet' });
  } else {
    missing.push({ measure: 'credit', reason: 'unknown' });
  }

  const plan = record(row.planIncluded);
  if (plan && finite(plan.vmHours) && plan.vmHours >= 0 && finite(plan.vmHoursRemaining) && (plan.periodEnd === null || isTime(plan.periodEnd))) {
    measures.push({ id: 'plan', label: 'Machine hours', type: 'entitlement', basis, unit: 'hours',
      included: plan.vmHours, remaining: plan.vmHoursRemaining, renewsAt: plan.periodEnd });
  } else {
    missing.push({ measure: 'entitlement', reason: row.planIncluded === null ? 'no_figure' : 'unknown' });
  }
  return { callId: 'limits', measures, missing, ...(row.canStart === false ? { blocked: true } : {}) };
}

function spend(json: unknown): ReadPart {
  const row = record(json);
  if (!row) return failed('spend', 'bad_answer');
  const { dollars, since, until } = row;
  if (!finite(dollars) || dollars < 0 || !isTime(since) || !isTime(until) || Date.parse(since) >= Date.parse(until)) {
    return { callId: 'spend', measures: [], missing: [{ measure: 'spend', reason: 'unknown' }] };
  }
  return { callId: 'spend', measures: [{ id: 'spend', label: 'Spend', type: 'spend', basis, unit: 'USD',
    amount: dollars, periodStart: since, periodEnd: until, note: 'machine time at list price' }] };
}

const read: KeyAdapter['read'] = async (account, ctx) => {
  const limitsAnswer = await ctx.request('limits');
  const spendAnswer = await ctx.request('spend');
  const limitsPart = limitsAnswer.ok ? limits(limitsAnswer.json) : failed('limits', limitsAnswer.kind, limitsAnswer.retryAfterMs);
  if (spendAnswer.ok) return { parts: [limitsPart, spend(spendAnswer.json)] };

  const spendPart = failed('spend', spendAnswer.kind, spendAnswer.retryAfterMs);
  if (spendAnswer.status === 403 && spendAnswer.code === 'owner_only' && account.scope?.startsWith('team_')) {
    spendPart.missing = [{ measure: 'spend', reason: 'no_permission', optional: true }];
  }
  return { parts: [limitsPart, spendPart] };
};

export const adapter = keyAdapter(info, calls, 5 * 60_000, read);
