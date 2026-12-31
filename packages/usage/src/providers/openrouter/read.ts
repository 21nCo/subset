import type { UsageWindow } from '../../index.js';
import { cleanLabel, isDay, isMeasureId, isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { Answer, KeyAdapter, Measure, MissingMeasure, ReadPart, SpendDay } from '../types.js';
import { calls } from './calls.js';
import { info } from './info.js';

type MeasureKind = MissingMeasure['measure'];
type Failure = Extract<Answer, { ok: false }>;
type Budget = Extract<Measure, { type: 'budget' }>;

const dayMs = 86_400_000;
const spendId = 'spend';
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const data = (json: unknown) => record(json)?.data;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const amount = (value: unknown): value is number => finite(value) && value >= 0;
const denied = (answer: Answer): answer is Failure & { status: 401 | 403 } => !answer.ok &&
  (answer.kind === 'key_rejected' && answer.status === 401 || answer.kind === 'no_permission' && answer.status === 403);

function missing(callId: string, measure: MeasureKind, reason: MissingMeasure['reason'], note?: string): ReadPart {
  return { callId, measures: [], missing: [{ measure, reason, ...(note ? { note } : {}) }] };
}

function optionalPermission(callId: string, measure: MeasureKind): ReadPart {
  return { callId, measures: [], missing: [{ measure, reason: 'no_permission', optional: true, note: 'this key may not read it' }] };
}

function failed(callId: string, measures: MeasureKind[], answer: Failure): ReadPart {
  const message = answer.kind === 'key_rejected' ? 'OpenRouter refused this key.'
    : answer.kind === 'no_permission' ? 'This key may not read this OpenRouter data.'
    : answer.kind === 'wrong_scope' ? 'Check the OpenRouter workspace ID or short name.'
    : answer.kind === 'rate_limited' ? 'OpenRouter asked Subset to wait.'
    : 'Could not read OpenRouter ' + (callId === 'key' ? 'key details' : callId) + '.';
  return { callId, measures: [], missing: measures.map((measure) => ({ measure, reason: 'failed' })),
    error: { kind: answer.kind, message, retryAfterMs: answer.retryAfterMs } };
}

function credits(json: unknown): ReadPart {
  const row = record(data(json));
  if (!row || !amount(row.total_credits) || !amount(row.total_usage)) return missing('credits', 'credit', 'unknown');
  const base = { type: 'credit', unit: 'USD', basis: 'calculated', expiresAt: null } as const;
  const part: ReadPart = { callId: 'credits', measures: [
    { ...base, id: 'balance', label: 'Credit balance', amount: row.total_credits - row.total_usage },
  ] };
  if (amount(row.grant_credits) && amount(row.grant_usage)) {
    part.measures.push({ ...base, id: 'grant', label: 'Grant credits', amount: row.grant_credits - row.grant_usage, partOf: 'balance' });
  } else if (row.grant_credits != null || row.grant_usage != null) {
    part.missing = [{ measure: 'credit', reason: 'unknown', note: 'grant balance not reported' }];
  }
  return part;
}

function activity(json: unknown, today: string, start: string): { part: ReadPart; spendDays?: SpendDay[] } {
  const rows = data(json);
  const unknown = { part: missing('activity', 'spend', 'unknown') };
  if (!Array.isArray(rows)) return unknown;
  const days = new Map<string, number>();
  for (const value of rows) {
    const row = record(value);
    if (!row || !isDay(row.date)) return unknown;
    if (row.date < start || row.date >= today) continue;
    if (!amount(row.usage)) return unknown;
    days.set(row.date, (days.get(row.date) ?? 0) + row.usage);
  }
  const spendDays = [...days].sort(([a], [b]) => a.localeCompare(b)).map<SpendDay & { amount: number }>(([date, amount]) =>
    ({ measureId: spendId, date, amount, currency: 'USD', timeZone: 'UTC', basis: 'reported' }));
  const total = spendDays.reduce((sum, day) => sum + day.amount, 0);
  if (!spendDays.length || !finite(total)) return unknown;
  const through = spendDays[spendDays.length - 1].date;
  const end = new Date(Date.parse(through) + dayMs).toISOString().slice(0, 10);
  return { part: { callId: 'activity', measures: [{
    id: spendId, type: 'spend', unit: 'USD', label: 'Spend this month', basis: 'provider-reported', amount: total,
    periodStart: start, periodEnd: end, note: `through ${through} UTC`,
  }] }, spendDays };
}

function resetPeriod(value: unknown): Budget['period'] {
  switch (value) {
    case 'daily': case 'day': return 'day';
    case 'weekly': case 'week': return 'week';
    case 'monthly': case 'month': return 'month';
    case 'none': case null: return 'none';
    default: return 'unknown';
  }
}

function budgets(callId: 'budgets' | 'key', rows: unknown): ReadPart {
  if (!Array.isArray(rows)) return missing(callId, 'budget', 'unknown');
  if (!rows.length) return missing(callId, 'budget', 'none_set');
  const ordinary = callId === 'key';
  const measures: Budget[] = [];
  const ids = new Set<string>();
  let incomplete = false;
  let blocked = false;
  for (const [index, value] of rows.entries()) {
    const row = record(value);
    const remaining = ordinary ? row?.remaining_usd : null;
    const used = ordinary ? row?.spend_usd : null;
    const resetsAt = ordinary ? row?.resets_at ?? null : null;
    if (ordinary && finite(remaining) && remaining <= 0) blocked = true;
    if (!row || !amount(row.limit_usd) || (ordinary && (!amount(used) || !finite(remaining)))
      || !(resetsAt === null || isTime(resetsAt))) {
      incomplete = true;
      continue;
    }
    const id = isMeasureId(row.id) && row.id.length <= 140 ? `${callId}:id:${row.id}` : `${callId}:row:${index}`;
    if (ids.has(id)) { incomplete = true; continue; }
    ids.add(id);
    const keyLimit = ordinary && row.type === 'key_limit';
    const label = (typeof row.name === 'string' && cleanLabel(row.name).trim()) || (keyLimit ? 'Key budget' : 'Budget');
    const period = resetPeriod(row.reset_interval);
    if (!ordinary && period === 'unknown') incomplete = true;
    measures.push({ id, label, type: 'budget', unit: 'USD', basis: 'provider-reported',
      limit: row.limit_usd, used: amount(used) ? used : null, remaining: finite(remaining) ? remaining : null,
      period, resetsAt, covers: ordinary ? 'Applies to this key' : 'Workspace', atLimit: ordinary ? 'stops' : 'unknown' });
  }
  measures.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  return { callId, measures, ...(blocked ? { blocked } : {}),
    ...(incomplete ? { missing: [{ measure: 'budget', reason: 'unknown' }] } : {}) };
}

function keyDetails(json: unknown, today: string): ReadPart {
  const row = record(data(json));
  const part = budgets('key', row?.budgets);
  const quota = record(row?.free_model_daily_requests);
  if (row && row.free_model_daily_requests == null) return part;
  const { limit, used, remaining } = quota ?? {};
  if (!amount(limit) || limit === 0 || !amount(used) || !amount(remaining)) {
    return { ...part, missing: [...(part.missing ?? []), { measure: 'quota', reason: 'unknown' }] };
  }
  const percent = (count: number) => Math.min(100, count / limit * 100);
  const window: UsageWindow = { limitId: 'free_model_daily_requests', label: 'Free model requests',
    kind: 'provider-reported-quota', usedPercent: percent(used), remainingPercent: percent(remaining),
    usedKind: 'calculated-estimate', remainingKind: 'calculated-estimate', durationMinutes: 1440,
    resetsAt: new Date(Date.parse(today) + dayMs).toISOString() };
  return { ...part, windows: [window] };
}

const read: KeyAdapter['read'] = async (account, ctx) => {
  const today = new Date(ctx.now()).toISOString().slice(0, 10);
  const start = `${today.slice(0, 7)}-01`;
  const noCompletedDay = { ...missing('activity', 'spend', 'no_figure', 'no completed day yet'), skipped: true as const };
  const noScope = missing('budgets', 'budget', 'needs_scope');
  const balance = await ctx.request('credits');
  let creditPart = balance.ok ? credits(balance.json) : failed('credits', ['credit'], balance);
  let keyPart = missing('key', 'quota', 'not_offered');
  let keyAccepted = false;
  // Billing permission alone cannot identify the key: owner keys can read credits,
  // and workspace management keys can be denied account-wide billing data.
  {
    const key = await ctx.request('key');
    const details = key.ok ? record(data(key.json)) : null;
    keyAccepted = details !== null;
    const ordinary = details && details.is_management_key !== true && (details.is_management_key === false
      || (Array.isArray(details.budgets) && details.budgets.length > 0) || details.free_model_daily_requests != null);
    if (ordinary && key.ok) return { parts: [
      denied(balance) ? optionalPermission('credits', 'credit') : creditPart,
      today === start ? noCompletedDay : optionalPermission('activity', 'spend'), keyDetails(key.json, today)] };
    if (key.ok && denied(balance)) creditPart = optionalPermission('credits', 'credit');
    if (!key.ok && denied(balance)) {
      const refused = balance.status === 401 && key.kind === 'key_rejected';
      if (balance.status === 401 && !refused) {
        creditPart = failed('credits', ['credit'], { ...balance, kind: 'no_permission' });
      }
      if (refused || !denied(key)) keyPart = failed('key', ['budget', 'quota'], key);
    } else if (!key.ok && !denied(key)) {
      keyPart = failed('key', ['budget', 'quota'], key);
    }
  }

  const activityAnswer = today === start ? null : await ctx.request('activity');
  const workspace = account.scope === undefined ? null : await ctx.request('budgets');
  const authorized = keyAccepted || balance.ok || activityAnswer?.ok || workspace?.ok;
  function managementFailure(callId: string, measure: MeasureKind, answer: Failure): ReadPart {
    if (!denied(answer)) return failed(callId, [measure], answer);
    if (authorized) return optionalPermission(callId, measure);
    return failed(callId, [measure], { ...answer, kind: 'no_permission' });
  }
  const spend: ReturnType<typeof activity> = !activityAnswer ? { part: noCompletedDay }
    : activityAnswer.ok ? activity(activityAnswer.json, today, start)
    : { part: managementFailure('activity', 'spend', activityAnswer) };
  const budgetPart = !workspace ? noScope : workspace.ok ? budgets('budgets', data(workspace.json))
    : managementFailure('budgets', 'budget', workspace);
  return { parts: [creditPart, spend.part, budgetPart, keyPart], spendDays: spend.spendDays };
};

export const adapter = keyAdapter(info, calls, 5 * 60_000, read);
