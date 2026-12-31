import type { Answer, KeyAccount, MissingMeasure, ReadContext, ReadPart } from './types.js';

type Call = 'charges' | 'credits' | 'budgets';
type Failure = Extract<Answer, { ok: false }>;
const measures: Record<Call, MissingMeasure['measure'][]> = {
  charges: ['spend'], credits: ['credit', 'entitlement', 'quota'], budgets: ['budget'],
};

export const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function failed(callId: Call, answer: Failure, explanation?: string): ReadPart {
  let { kind } = answer;
  // Only the team API uses 401 for the scope and 403 for a refused token.
  if (callId !== 'credits') {
    if (answer.status === 403 && kind === 'no_permission') kind = 'key_rejected';
    if (answer.status === 401 && kind === 'key_rejected') kind = 'wrong_scope';
  }
  const message = kind === 'key_rejected' ? (callId === 'credits' ? 'Vercel refused this gateway key.'
    : 'Vercel refused this token: it is wrong, expired or not allowed to read this')
    : kind === 'wrong_scope' ? 'the team ID is missing or was not accepted'
    : kind === 'missing_key' ? 'Set the Vercel key variable and restart Subset.'
    : kind === 'rate_limited' ? 'Vercel asked Subset to wait.'
    : kind === 'no_permission' ? 'This key may not read gateway credits.'
    : callId === 'charges' && kind === 'bad_answer' && answer.code === 'too_large' ? 'too many charges to add up'
    : 'Could not read Vercel ' + callId + '.';
  return { callId, measures: [], missing: measures[callId].map((measure) => ({ measure, reason: 'failed' })),
    error: { kind, message: explanation ?? message, retryAfterMs: answer.retryAfterMs } };
}

export function teamSetup(callId: 'budgets' | 'charges', account: KeyAccount, ctx: ReadContext): ReadPart | null {
  const hasToken = ctx.hasKey('team');
  if (account.scope && hasToken) return null;
  if (callId === 'budgets') return { callId, measures: [],
    missing: [{ measure: 'budget', reason: hasToken ? 'needs_scope' : 'needs_second_key' }] };
  return failed(callId, { ok: false, kind: account.scope ? 'missing_key' : 'wrong_scope',
    status: null, code: null, retryAfterMs: null });
}
