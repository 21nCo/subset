import { cleanLabel, isMeasureId, isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { KeyAdapter, Measure, MissingMeasure, ReadPart } from '../types.js';
import { failed, record, teamSetup } from '../vercel-shared.js';
import { calls } from './calls.js';
import { info } from './info.js';

type Budget = Extract<Measure, { type: 'budget' }>;

function amount(value: unknown): number | null {
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function reset(value: unknown): string | null {
  if (isTime(value)) return value;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  const date = new Date(value < 1e11 ? value * 1000 : value);
  return Number.isFinite(date.getTime()) && isTime(date.toISOString()) ? date.toISOString() : null;
}

function credits(json: unknown): ReadPart {
  const row = record(json);
  const balance = typeof row?.balance === 'string' ? amount(row.balance) : null;
  const missing: MissingMeasure[] = [];
  const part: ReadPart = { callId: 'credits', measures: [], missing };
  if (balance === null) missing.push({ measure: 'credit', reason: 'unknown' });
  else part.measures.push({ type: 'credit', id: 'balance', label: 'Credit balance', amount: balance,
    basis: 'provider-reported', unit: 'USD', expiresAt: null });

  const pass = record(row?.token_pass);
  if (!pass) {
    const reason = row && row.token_pass == null ? 'plan_required' : 'unknown';
    missing.push({ measure: 'entitlement', reason }, { measure: 'quota', reason });
    return part;
  }
  const remaining = amount(pass.remaining);
  const renewsAt = reset(pass.resets_at);
  if (remaining === null || !renewsAt) missing.push({ measure: 'entitlement', reason: 'unknown' });
  else part.measures.push({ type: 'entitlement', id: 'token_pass', label: 'Token pass', included: null,
    basis: 'provider-reported', unit: 'USD', remaining, renewsAt });

  const window = record(pass.window);
  const limit = amount(window?.limit);
  const used = amount(window?.used);
  const resetsAt = reset(window?.resets_at);
  const idle = window?.resets_at === null && used === 0;
  if (pass.window === null) missing.push({ measure: 'quota', reason: 'not_offered' });
  else if (limit === null || limit <= 0 || used === null || used < 0 || (!resetsAt && !idle)) {
    missing.push({ measure: 'quota', reason: 'unknown' });
  } else {
    const usedPercent = Math.min(100, used / limit * 100);
    part.windows = [{ limitId: 'token_pass', label: 'Token pass', kind: 'provider-reported-quota',
      usedPercent, remainingPercent: 100 - usedPercent, usedKind: 'calculated-estimate',
      remainingKind: 'calculated-estimate', durationMinutes: 300, resetsAt }];
  }
  return part;
}

function periodOf(value: unknown): Budget['period'] {
  switch (value) {
    case 'day': case 'daily': return 'day';
    case 'week': case 'weekly': return 'week';
    case 'month': case 'monthly': return 'month';
    case 'billing': return 'billing';
    case 'none': case null: return 'none';
    default: return 'unknown';
  }
}

function budgets(json: unknown): ReadPart {
  const rows = Array.isArray(json) ? json : record(json)?.budgets;
  const measures: Budget[] = [];
  const ids = new Set<string>();
  let incomplete = false;
  let blocked = false;
  if (!Array.isArray(rows)) return { callId: 'budgets', measures, missing: [{ measure: 'budget', reason: 'unknown' }] };
  for (const [index, value] of rows.entries()) {
    const row = record(value);
    if (row?.active === false || row?.archived === true || row?.archivedAt != null) continue;
    const limit = amount(row?.limitAmount);
    const used = amount(row?.currentSpend);
    if (row?.active !== true || limit === null || limit < 0 || used === null || used < 0) {
      incomplete = true;
      continue;
    }
    if (row.scopeType === 'team' && used >= limit) blocked = true;
    const covers = typeof row.scopeType === 'string' ? cleanLabel(row.scopeType).trim() : '';
    const period = periodOf(row.refreshPeriod);
    if (!covers || period === 'unknown') incomplete = true;
    const scoped = `${row.scopeType}:${row.scopeId}`;
    const entity = typeof row.scopeId === 'string' && isMeasureId(scoped) ? scoped : null;
    const identity = isMeasureId(row.quotaEntityId) ? row.quotaEntityId : entity;
    const id = identity && identity.length <= 140 ? `budget:id:${identity}` : `budget:row:${index}`;
    if (ids.has(id)) { incomplete = true; continue; }
    ids.add(id);
    const label = (typeof row.name === 'string' && cleanLabel(row.name).trim()) || 'Budget';
    measures.push({ type: 'budget', id, label, basis: 'provider-reported', unit: 'USD', limit, used,
      remaining: null, period, resetsAt: null, covers: covers || 'Unknown', atLimit: 'stops' });
  }
  measures.sort((a, b) => Number(b.covers === 'team') - Number(a.covers === 'team')
    || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const part: ReadPart = { callId: 'budgets', measures, blocked };
  if (incomplete || !measures.length) part.missing = [{ measure: 'budget', reason: incomplete ? 'unknown' : 'none_set' }];
  return part;
}

const read: KeyAdapter['read'] = async (account, ctx) => {
  // A single variable name can contain both VERCEL and AI_GATEWAY.
  const { gateway, team } = account.credentials;
  if (gateway && gateway === team) {
    return { parts: [failed('credits', { ok: false, kind: 'key_rejected', status: null, retryAfterMs: null, code: null },
      'Use separate variables for the gateway key and team token.')] };
  }
  const credit = await ctx.request('credits');
  const first = credit.ok ? credits(credit.json) : failed('credits', credit);
  const skipped = teamSetup('budgets', account, ctx);
  if (skipped) return { parts: [first, skipped] };
  const budget = await ctx.request('budgets');
  return { parts: [first, budget.ok ? budgets(budget.json) : failed('budgets', budget)] };
};

export const adapter = keyAdapter(info, calls, 5 * 60_000, read);
