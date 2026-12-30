import { isDay, isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { Answer, ErrorKind, KeyAdapter, MissingMeasure, ReadPart } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

type CallId = 'credit' | 'spend' | 'contract';
type Row = Record<string, unknown>;
const measure = { credit: 'credit', spend: 'spend', contract: 'entitlement' } as const;
const usd = { unit: 'USD', basis: 'provider-reported' } as const;

const record = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
// Connect JSON accepts the protobuf field name as well as its JSON name.
const field = (row: Row, json: string, proto: string): unknown => Object.hasOwn(row, json) ? row[json] : row[proto];

function dollars(value: unknown, defaultZero = false): number | null {
  if (value === undefined && defaultZero) return 0;
  const cents = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
  return typeof cents === 'number' && Number.isSafeInteger(cents) ? cents / 100 : null;
}

function endDay(value: unknown): string | null {
  if (isTime(value)) return value.slice(0, 10);
  if (!record(value)) return null;
  const { year, month, day } = value;
  if (![year, month, day].every((part) => typeof part === 'number' && Number.isInteger(part))) return null;
  const date = [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  return isDay(date) ? date : null;
}

function missingEntry(callId: CallId, reason: MissingMeasure['reason'], extra?: Pick<MissingMeasure, 'note' | 'optional'>): MissingMeasure {
  return { measure: measure[callId], reason, ...extra };
}

function missing(callId: CallId, reason: MissingMeasure['reason'], extra?: Pick<MissingMeasure, 'note' | 'optional'>): ReadPart {
  return { callId, measures: [], missing: [missingEntry(callId, reason, extra)] };
}

function failed(callId: CallId, kind: ErrorKind, retryAfterMs: number | null): ReadPart {
  if (kind === 'no_permission' && callId !== 'credit') return missing(callId, kind, { optional: true });
  if (kind === 'plan_required' && callId !== 'credit') return { ...missing(callId, kind), skipped: true };
  const message = kind === 'key_rejected' ? 'Depot refused this token.'
    : kind === 'no_permission' ? 'This token may not read Depot credit.'
    : kind === 'rate_limited' ? 'Depot asked Subset to wait.'
    : 'Could not read Depot ' + callId + '.';
  return { ...missing(callId, 'failed'), error: { kind, message, retryAfterMs } };
}

const connectKinds = new Map<string, ErrorKind>([
  ['unauthenticated', 'key_rejected'],
  ['permission_denied', 'no_permission'],
  ['failed_precondition', 'plan_required'],
  ['resource_exhausted', 'rate_limited'],
  ['unavailable', 'provider_down'],
]);

function credit(row: Row): ReadPart {
  const { currency } = row;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/i.test(currency)) return missing('credit', 'unknown');
  if (currency.toUpperCase() !== 'USD') return missing('credit', 'other_currency');
  const amount = dollars(field(row, 'remainingCreditMinor', 'remaining_credit_minor'));
  const asOf = field(row, 'observedAt', 'observed_at');
  if (amount === null || amount < 0 || !isTime(asOf)) return missing('credit', 'unknown');
  return { callId: 'credit', measures: [
    { ...usd, id: 'balance', label: 'Credit balance', type: 'credit', amount, expiresAt: null, asOf },
  ] };
}

function spend(row: Row): ReadPart {
  const { upcoming } = row;
  if (upcoming === undefined) return missing('spend', 'no_figure', { note: 'no open bill yet' });
  if (!record(upcoming)) return missing('spend', 'unknown');
  const total = dollars(upcoming.total, true);
  const due = dollars(field(upcoming, 'amountDue', 'amount_due'), true);
  const start = field(upcoming, 'periodStart', 'period_start');
  const end = field(upcoming, 'periodEnd', 'period_end');
  const periodStart = isTime(start) ? start : null;
  const periodEnd = isTime(end) ? end : null;
  if (total === null || total < 0 || (start !== undefined && !periodStart) || (end !== undefined && !periodEnd)
    || (periodStart && periodEnd && Date.parse(periodStart) >= Date.parse(periodEnd))) return missing('spend', 'unknown');
  const base = { ...usd, type: 'spend', periodStart, periodEnd, note: 'estimate' } as const;
  const part: ReadPart = { callId: 'spend', measures: [
    { ...base, id: 'spend', label: 'Current period spend', amount: total },
  ] };
  if (!periodStart || !periodEnd) part.missing = [missingEntry('spend', 'unknown', { note: 'billing period not reported' })];
  if (due === null || due < 0) {
    part.missing = [...(part.missing ?? []), missingEntry('spend', 'unknown', { note: 'amount due not reported' })];
  } else {
    part.measures.push({ ...base, id: 'amount-due', label: 'Amount due after credit', amount: due, partOf: 'spend' });
  }
  return part;
}

function contract(row: Row): ReadPart {
  const { contract: details } = row;
  if (details === undefined) return missing('contract', 'plan_required');
  if (!record(details)) return missing('contract', 'unknown');
  const amount = (json: string, proto: string) => {
    const value = field(row, json, proto);
    return dollars(value === undefined ? field(details, json, proto) : value, true);
  };
  const included = amount('usageBucketValue', 'usage_bucket_value');
  const remaining = amount('remainingCredit', 'remaining_credit');
  const end = field(details, 'endDate', 'end_date');
  const endsOn = endDay(end);
  if (included === null || included < 0 || remaining === null || (end !== undefined && !endsOn)) return missing('contract', 'unknown');
  return { callId: 'contract', measures: [
    { ...usd, id: 'contract', label: 'Yearly contract', type: 'entitlement', included, remaining, renewsAt: null, endsOn },
  ], ...(endsOn ? {} : { missing: [missingEntry('contract', 'unknown', { note: 'contract end not reported' })] }) };
}

function readPart(callId: CallId, answer: Answer): ReadPart {
  if (!answer.ok) {
    const kind = answer.code === null ? answer.kind : connectKinds.get(answer.code) ?? 'bad_answer';
    return failed(callId, kind, answer.retryAfterMs);
  }
  return record(answer.json) ? readers[callId](answer.json) : failed(callId, 'bad_answer', null);
}

const readers = { credit, spend, contract };
const read: KeyAdapter['read'] = async (_account, ctx) => ({ parts: [
  readPart('credit', await ctx.request('credit')),
  readPart('spend', await ctx.request('spend')),
  readPart('contract', await ctx.request('contract')),
] });

export const adapter = keyAdapter(info, calls, 30 * 60_000, read);
