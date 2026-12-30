import { isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { Answer, KeyAdapter, Measure, MissingMeasure, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const dollars = (value: unknown) => {
  const amount = typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  return typeof amount === 'number' && Number.isFinite(amount) ? amount : null;
};
const base = { unit: 'USD', basis: 'provider-reported' } as const;

const affected = { balance: 'spend', wallets: 'credit', alerts: 'budget' } as const;
type Call = keyof typeof affected;
type Failure = Pick<Extract<Answer, { ok: false }>, 'kind' | 'retryAfterMs'>;

function missing(callId: Call, reason: MissingMeasure['reason']): ReadPart {
  return { callId, measures: [], missing: [{ measure: affected[callId], reason }] };
}

function failed(callId: Call, error: Failure): ReadPart {
  const { kind, retryAfterMs } = error;
  const message = kind === 'key_rejected' ? 'DigitalOcean refused this token.'
    : kind === 'no_permission' ? 'This token may not read this DigitalOcean billing data.'
    : kind === 'rate_limited' ? 'DigitalOcean asked Subset to wait.'
    : `Could not read DigitalOcean ${callId === 'alerts' ? 'spend alerts' : callId}.`;
  return { ...missing(callId, 'failed'), error: { kind, message, retryAfterMs } };
}

function balance(row: Record<string, unknown>): ReadPart {
  const amount = dollars(row.month_to_date_usage);
  if (amount === null || amount < 0 || !isTime(row.generated_at)) return missing('balance', 'unknown');
  return { callId: 'balance', measures: [{ ...base, id: 'spend', type: 'spend', label: 'Month-to-date spend',
    amount, asOf: row.generated_at, periodStart: null, periodEnd: null }] };
}

function reportedId(row: Record<string, unknown>, index: number) {
  return typeof row.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(row.id) ? `id:${row.id}` : `row:${index}`;
}

function wallets(row: Record<string, unknown>): ReadPart {
  const measures: Measure[] = [];
  const omissions: MissingMeasure[] = [];
  const credit = { ...base, type: 'credit', expiresAt: null } as const;
  const prepaid = dollars(row.account_prepaid_balance);
  if (prepaid === null) omissions.push({ measure: 'credit', reason: 'unknown', note: 'prepaid balance not reported' });
  else measures.push({ ...credit, id: 'prepaid', label: 'Prepaid balance', amount: prepaid });

  const trial = record(row.trial_credit);
  const amount = dollars(trial?.balance);
  const expiresAt = trial?.expires_at ?? null;
  if (amount === null || !(expiresAt === null || isTime(expiresAt))) {
    omissions.push({ measure: 'credit', reason: 'unknown', note: 'trial credit not reported' });
  } else {
    measures.push({ ...credit, id: 'trial', label: 'Trial credit', amount, expiresAt,
      ...(expiresAt === null ? {} : { expiryCovers: 'earliest' as const }) });
  }

  const ids = new Set<string>();
  let incomplete = !Array.isArray(row.wallets);
  if (Array.isArray(row.wallets)) {
    for (const [index, value] of row.wallets.entries()) {
      const wallet = record(value);
      const amount = dollars(wallet?.balance);
      if (!wallet || amount === null) { incomplete = true; continue; }
      const id = `wallet:${reportedId(wallet, index)}`;
      if (ids.has(id)) { incomplete = true; continue; }
      ids.add(id);
      measures.push({ ...credit, id, label: 'Wallet balance', amount });
    }
  }
  if (incomplete) omissions.push({ measure: 'credit', reason: 'unknown', note: 'wallet balances not fully reported' });
  return { callId: 'wallets', measures, ...(omissions.length ? { missing: omissions } : {}) };
}

function alerts(row: Record<string, unknown>): ReadPart {
  if (!Array.isArray(row.spend_alerts)) return missing('alerts', 'unknown');
  const measures: Measure[] = [];
  const ids = new Set<string>();
  let incomplete = false;
  for (const [index, value] of row.spend_alerts.entries()) {
    const alert = record(value);
    const scope = record(alert?.scope)?.type;
    if (scope === 'model_access_key') continue;
    const limit = dollars(alert?.threshold_amount);
    // Only an explicitly account-wide alert applies to the account's spend.
    if (!alert || scope !== 'account' || limit === null || limit < 0) { incomplete = true; continue; }
    const id = `alert:${reportedId(alert, index)}`;
    if (ids.has(id)) { incomplete = true; continue; }
    ids.add(id);
    measures.push({ ...base, id, type: 'budget', label: 'Account spend alert', limit,
      used: null, remaining: null, period: 'unknown', resetsAt: null, covers: 'Account', atLimit: 'message', note: 'alerts only' });
  }
  if (!measures.length) return missing('alerts', incomplete ? 'unknown' : 'none_set');
  return { callId: 'alerts', measures, ...(incomplete ? { missing: missing('alerts', 'unknown').missing } : {}) };
}

const parse = { balance, wallets, alerts };
const read: KeyAdapter['read'] = async (_account, ctx) => ({
  parts: await Promise.all((['balance', 'wallets', 'alerts'] as const).map(async (callId) => {
    const answer = await ctx.request(callId);
    if (!answer.ok) return failed(callId, answer);
    const row = record(answer.json);
    if (!row) return failed(callId, { kind: 'bad_answer', retryAfterMs: null });
    return parse[callId](row);
  })),
});

export const adapter = keyAdapter(info, calls, 15 * 60_000, read);
