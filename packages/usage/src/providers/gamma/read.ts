import { cleanLabel } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { ErrorKind, KeyAdapter, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

function failed(kind: ErrorKind, retryAfterMs: number | null = null): ReadPart {
  const message = kind === 'missing_key' ? 'The required variable is not set.'
    : kind === 'key_rejected' ? 'Gamma refused this key.'
    : kind === 'no_permission' ? 'This key may not read Gamma usage.'
    : kind === 'rate_limited' ? 'Gamma asked Subset to wait.'
    : 'Could not read Gamma usage.';
  return { callId: 'me', measures: [], missing: [
    { measure: 'credit', reason: 'failed' }, { measure: 'entitlement', reason: 'failed' },
  ], error: { kind, message, retryAfterMs } };
}

const read: KeyAdapter['read'] = async (_account, ctx) => {
  const answer = await ctx.request('me');
  if (!answer.ok) return { parts: [failed(answer.kind, answer.retryAfterMs)] };
  const { json } = answer;
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { parts: [failed('bad_answer')] };
  }
  const { creditsRemaining, planTier, workspaceId, userId } = json as Record<string, unknown>;
  const plan = typeof planTier === 'string' ? cleanLabel(planTier).trim() || null : null;
  const measures: ReadPart['measures'] = [];
  const missing: NonNullable<ReadPart['missing']> = [];
  if (typeof creditsRemaining === 'number' && Number.isFinite(creditsRemaining)) {
    measures.push({ id: 'creditsRemaining', label: 'Credits remaining', type: 'credit', unit: 'credits',
      basis: 'provider-reported', amount: creditsRemaining, expiresAt: null });
  } else missing.push({ measure: 'credit', reason: 'unknown' });
  if (!plan) missing.push({ measure: 'entitlement', reason: 'unknown' });

  const identity = typeof workspaceId === 'string' && workspaceId.trim() && typeof userId === 'string' && userId.trim()
    ? JSON.stringify([workspaceId, userId]) : undefined;
  return { parts: [{ callId: 'me', measures, missing }], plan, identity };
};

export const adapter = keyAdapter(info, calls, 15 * 60_000, read);
