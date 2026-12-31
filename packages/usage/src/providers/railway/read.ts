import { cleanLabel } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { Answer, ErrorKind, KeyAdapter, MissingMeasure, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

const affected = {
  plan: ['entitlement'],
  customer: ['credit', 'spend', 'budget'],
  agent: ['budget'],
} as const;
type Call = keyof typeof affected;
type Failure = Pick<Extract<Answer, { ok: false }>, 'kind' | 'retryAfterMs'>;
type GraphqlAnswer = { data: Record<string, unknown> } | { error: Failure };

function missing(callId: Call, reason: MissingMeasure['reason']): MissingMeasure[] {
  return affected[callId].map((measure) => ({ measure, reason }));
}

function failed(callId: Call, error: Failure): ReadPart {
  const { kind } = error;
  const message = kind === 'key_rejected' ? 'Railway refused this workspace token.'
    : kind === 'no_permission' ? 'This token may not read this Railway data.'
    : kind === 'wrong_scope' ? 'Check the Railway workspace ID.'
    : kind === 'rate_limited' ? 'Railway asked Subset to wait.'
    : `Could not read Railway ${callId === 'customer' ? 'billing' : callId === 'agent' ? 'agent usage' : 'plan'}.`;
  return { callId, measures: [], missing: missing(callId, 'failed'), error: { ...error, message } };
}

function errorOf(value: unknown): ErrorKind {
  const error = record(value);
  const code = record(error?.extensions)?.code;
  const path = Array.isArray(error?.path) ? error.path : [];
  const message = typeof error?.message === 'string' ? error.message.trim() : '';
  if (code === 'UNAUTHENTICATED' || code === 'INVALID_TOKEN'
    || /^(?:invalid|expired|missing) (?:api |workspace )?token[.!]?$/i.test(message)
    || /^unauthenticated[.!]?$/i.test(message)) return 'key_rejected';
  const workspaceLookup = !path.length || (path.length === 1 && (path[0] === 'workspace' || path[0] === 'agentUsage'));
  if (code === 'WORKSPACE_NOT_FOUND' || /^(?:unknown workspace|workspace not found)\b/i.test(message)
    || (workspaceLookup && (code === 'NOT_FOUND' || /^not found[.!]?$/i.test(message)))) return 'wrong_scope';
  if (code === 'FORBIDDEN' || code === 'PERMISSION_DENIED' || /^(?:forbidden|permission denied|access denied)[.!]?$/i.test(message)) {
    return 'no_permission';
  }
  if (code === 'UNAUTHORIZED' || /^(?:not authorized|unauthorized)[.!]?$/i.test(message)) {
    return path.length ? 'no_permission' : 'key_rejected';
  }
  return 'bad_answer';
}

function graphql(answer: Answer): GraphqlAnswer {
  if (!answer.ok) return { error: { kind: answer.kind, retryAfterMs: answer.retryAfterMs } };
  const reply = record(answer.json);
  const errors = reply?.errors;
  if (Array.isArray(errors) && errors.length) {
    const kinds = new Set(errors.map(errorOf));
    const recognized = (['key_rejected', 'wrong_scope', 'no_permission'] as const).find((kind) => kinds.has(kind));
    return { error: { kind: recognized ?? 'bad_answer', retryAfterMs: null } };
  }
  const data = record(reply?.data);
  return data && (errors === undefined || Array.isArray(errors)) ? { data }
    : { error: { kind: 'bad_answer', retryAfterMs: null } };
}

function figures(callId: 'customer' | 'agent', row: Record<string, unknown> | null): ReadPart {
  const limit = callId === 'customer' ? record(row?.usageLimit) : null;
  const hardLimit = limit?.hardLimit;
  const blocked = limit?.isOverLimit === true && typeof hardLimit === 'number' && Number.isFinite(hardLimit) && hardLimit >= 0;
  // All monetary fields stay here until their units are verified.
  return { callId, measures: [], missing: missing(callId, 'unknown'), ...(blocked ? { blocked } : {}) };
}

const read: KeyAdapter['read'] = async (_account, ctx) => {
  const [plan, customer, agent] = await Promise.all([
    ctx.request('plan').then(graphql), ctx.request('customer').then(graphql), ctx.request('agent').then(graphql),
  ]);
  const planValue = 'data' in plan ? record(plan.data.workspace)?.plan : null;
  const label = typeof planValue === 'string' ? cleanLabel(planValue).trim() : '';
  const planName = /^[_A-Za-z][_0-9A-Za-z]*$/.test(label) ? label : null;
  return { plan: planName, parts: [
    'error' in plan ? failed('plan', plan.error)
      : { callId: 'plan', measures: [], ...(planName ? {} : { missing: missing('plan', 'unknown') }) },
    'error' in customer ? failed('customer', customer.error) : figures('customer', record(record(customer.data.workspace)?.customer)),
    'error' in agent ? failed('agent', agent.error) : figures('agent', record(agent.data.agentUsage)),
  ] };
};

export const adapter = keyAdapter(info, calls, 15 * 60_000, read);
