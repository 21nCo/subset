import { credentialEnvAllowed, ranOut, readUsageStatus, type UsageAccount, type UsageStatus } from '../index.js';
import { cleanLabel, isDay, measuresOf, missingMakesPartial, type ErrorKind, type Measure, type MissingMeasure } from '../measures.js';
import type { MeasureHistory } from '../measure-history.js';
import type { ConnectedProfile } from './client.js';
import { dayLabel, graphDays } from './graphs.js';
import { historyWindowKey, type UsageHistory } from '../history.js';
import { accountName, accountService, isSnapshotAccount, planName, seriesOf, usedOf, windowGroups, windowTitle } from '../present.js';
import { stopText } from './keys.js';
import { here } from './place.js';
import { ago, DAY, hasPage, loginService, measureKind, MEASURES, missingText, outdated, programOf, provider, spendZone, unread, upper, usd, type Credit, type Spend, type Cap, type PlanAmount, type Account, type AccountState, type Quota } from './model.js';

const STATES: Record<UsageAccount['state'], AccountState> = { ok: 'ok', partial: 'partly', blocked: 'blocked', unauthorized: 'signed-out', unavailable: 'down', unsupported: 'other-plan' };
/** The provider's reasons in a few words; the whole sentences stay in the account's details. */
const WHY: Record<string, string> = {
  rate_limit_reached: 'limit reached', workspace_owner_credits_depleted: 'workspace credits used up', workspace_member_credits_depleted: 'workspace credits used up', workspace_owner_usage_limit_reached: 'workspace limit reached', workspace_member_usage_limit_reached: 'workspace limit reached', spend_control_reached: 'spending limit reached',
  ordinary_usage_denied: 'included usage stopped', partial_quota: 'some quotas not read', devin_no_quota: 'no quota given',
};
/** The most telling reason first: why usage stopped, before the fact that it did. */
const why = (codes: string[]) => { const known = codes.filter((code) => WHY[code]); return WHY[known.find((code) => code !== 'ordinary_usage_denied') ?? known[0]]; };
/** What stopped each provider, in a few words. */
const STOPPED: Partial<Record<string, string>> = { openrouter: 'budget used up', 'vercel-ai-gateway': 'team budget used up', boat: 'can’t start sandboxes', instabox: 'budget refuses sandboxes', railway: 'over its limit' };
const PART: Record<MissingMeasure['measure'], string> = { quota: 'quota', credit: 'credits', spend: 'spend', budget: 'budget', entitlement: 'plan' };
/** The one reason that fits beside the state. The whole text stays in the account's window. */
function shortWhy(account: UsageAccount, state: AccountState, id: string, missing: MissingMeasure[], profile?: ConnectedProfile): string | undefined {
  const known = why(account.errors.map((error) => error.code));
  if (known) return known;
  if (state === 'blocked') return STOPPED[id];
  if (state === 'key-refused') return 'make a new key';
  if (state === 'key-missing' && account.errors.some((error) => error.code === 'key_removed')) return 'no key';
  if (state === 'sign-in-ran-out') return `open ${programOf(account.provider)}${ranOut(account) === 'maybe' ? ' or sign in again' : ''}`;
  if (state === 'signed-out' || state === 'sign-in-refused') return 'sign in again';
  if (state === 'older' && account.state !== 'ok') return account.errors.some((error) => error.kind === 'bad_answer') ? 'answer not readable' : `${provider(id).name} doesn’t answer`;
  if (state === 'waiting' && profile?.collector?.state === 'not-installed') return 'collector not installed';
  if (state !== 'partly') return undefined;
  const item = missing.find((entry) => missingMakesPartial(entry));
  if (!item) return undefined;
  const part = PART[item.measure];
  return item.reason === 'no_permission' ? `key can’t see ${part}` : item.reason === 'failed' ? `${part} not read`
    : item.reason === 'other_currency' ? `${part} in another currency` : id === 'railway' ? 'unit not given' : `${part} not given`;
}
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function quotas(account: UsageAccount, history: UsageHistory | undefined, now: number): Quota[] {
  const groups = windowGroups(account); const seen = new Set<string>();
  return account.windows.flatMap((window): Quota[] => {
    const used = usedOf(window); if (used === null) return [];
    const group = groups?.find((item) => item.windows.includes(window)); const title = cleanLabel(provider(account.provider).category === 'coding' && account.provider !== 'cursor-local' ? windowTitle(account, window).replace(/ usage$/, '') : window.label);
    const base = group && group.id !== 'core' && group.id !== 'standard' ? `${group.label} ${title.charAt(0).toLowerCase()}${title.slice(1)}` : title;
    let label = base; let count = 1;
    while (seen.has(label)) label = `${base} ${++count}`;
    seen.add(label);
    const reset = window.resetsAt ? (Date.parse(window.resetsAt) - now) / 3_600_000 : NaN;
    return [{ ...(group ? { group: group.label } : {}), label, used, resetsInH: reset > 0 ? reset : null, hours: window.durationMinutes ? window.durationMinutes / 60 : undefined, past: seriesOf(history, account)?.[historyWindowKey(window)]?.filter(([time]) => time <= now) }];
  });
}

const errors: Record<ErrorKind, [AccountState, string]> = {
  missing_key: ['key-missing', 'Set the variable where Subset runs and restart Subset.'],
  key_rejected: ['key-refused', 'Check the key and restart Subset.'],
  wrong_scope: ['id-not-found', 'Check the ID and that it belongs to this key.'],
  plan_required: ['other-plan', 'This plan doesn’t include access to usage.'],
  no_permission: ['not-allowed', 'This key isn’t allowed to read usage.'],
  rate_limited: ['waiting', 'The provider asked Subset to wait.'],
  provider_down: ['down', 'The provider is unavailable.'],
  timeout: ['down', 'The provider didn’t answer in time.'],
  bad_answer: ['down', 'Subset couldn’t read the answer.'],
  newer_version: ['newer', 'Needs a newer Subset'],
};
/** Why Subset does not have a key that this computer keeps. */
const KEY_CODES: Record<string, AccountState> = {
  key_removed: 'key-missing', key_gone: 'key-missing', key_store_locked: 'key-locked',
  key_store_refused: 'key-unread', key_store_unavailable: 'key-unread', key_store_failed: 'key-unread',
};
function lostText(code: string): string {
  const { store, short, computer, password } = here.words;
  if (code === 'key_removed') return 'You removed its key. Paste one to read this account again.';
  if (code === 'key_gone') return `Its key is no longer in ${store}. Paste it again to read this account.`;
  if (code === 'key_store_locked') return `${upper(store)} is locked, or a window of ${computer} is still waiting for you, so Subset can’t get this key. Answer or close that window, try again, and enter ${password} when it asks.`;
  if (code === 'key_store_refused') return `${upper(computer)} didn’t let Subset use ${short}, or couldn’t ask you, so it can’t get this key. Try again at ${computer}, and choose Allow when it asks.`;
  if (code === 'key_store_failed') return `Subset couldn’t get this key. ${upper(store)} may be locked, ${password} may have been wrong, or access wasn’t allowed. Unlock it, try again, and choose Allow when ${computer} asks.`;
  return `Subset can’t use ${store} now, so it can’t get this key. Try again.`;
}
/** How the service ends its message about a refused key that this computer keeps. The agent's view has no profile that says so. */
const REPLACE = 'replace it here.';
/** And about one in a variable. */
const RESTART = 'Check the key and restart Subset.';
/** For an account whose key this computer keeps: a variable or a restart never helps there. */
function keptText(kind: ErrorKind, service: string, account: UsageAccount, dashboard: boolean): string | undefined {
  const item = provider(service);
  if (kind === 'key_rejected') return `${item.name} ${account.observedAt ? 'no longer accepts' : 'doesn’t accept'} this key. ${dashboard ? 'Paste a new one.' : 'Replace it in the dashboard.'}`;
  if (kind === 'missing_key') return `This account has no key. ${dashboard ? 'Paste one to read it.' : 'Add one in the dashboard.'}`;
  if (kind === 'no_permission' && dashboard) return stopText(item, { fail: 'narrow' }, here.words);
  if ((kind === 'provider_down' || kind === 'timeout') && !account.observedAt) return `${item.name} didn’t answer, so this key isn’t checked yet.`;
  if (kind === 'rate_limited') return `${item.name} asked Subset to wait.${account.observedAt ? ' These are its last values.' : ''}`;
  return undefined;
}
export function errorText(kind: ErrorKind, service?: string, message?: string) {
  if (service === 'vercel' || service === 'vercel-ai-gateway') {
    if (kind === 'wrong_scope') return 'The team ID is missing or was not accepted.';
    if (kind === 'key_rejected' && (service === 'vercel' || message?.startsWith('Vercel refused this token'))) {
      return 'Vercel refused this token: it is wrong, expired or not allowed to read this. Check the key and restart Subset.';
    }
    if (kind === 'bad_answer' && message?.includes('too many charges to add up')) return 'Too many charges to add up.';
  }
  return errors[kind][1];
}
/** Names the variable a person has to look at, where only one can be meant. */
function keyText(kind: ErrorKind, service: string, variable: string, values: boolean): string | undefined {
  if (here.keeps && kind === 'missing_key') return `\`${variable}\` isn’t set any more, so Subset has no key for this account. Paste the key once and it stays in ${here.words.store}.`;
  if (here.keeps && kind === 'key_rejected') return `${service} doesn’t accept the key in \`${variable}\`. Paste a new key and it is kept in ${here.words.store}.`;
  if (kind === 'missing_key') return `\`${variable}\` isn’t set where Subset runs. Set it, then restart Subset.`;
  if (kind === 'key_rejected') return `${service} doesn’t accept the key in \`${variable}\`. Make a new key, put it in that variable and restart Subset.`;
  if (kind === 'no_permission') return `The key in \`${variable}\` works, but it isn’t allowed to read usage.`;
  if (kind === 'rate_limited') return `${service} asked Subset to wait.${values ? ' These are its last values.' : ''}`;
  return undefined;
}
/** What an account that was read in part is missing. */
const partText = (missing: MissingMeasure[]) => {
  const parts = missing.filter((entry) => missingMakesPartial(entry));
  return parts.length ? `${parts.map((item) => `${MEASURES[measureKind(item.measure)]}: ${(item.reason === 'unknown' && item.note || missingText(item)).replace(/\.$/, '').toLowerCase()}`).join('. ')}.` : '';
};
const blocked: Record<string, string> = {
  openrouter: 'A budget is used up. Requests are refused.',
  'vercel-ai-gateway': 'The team budget is used up. Every request of the team is refused.',
  boat: 'boat.dev says this account can’t start or run sandboxes now.',
  instabox: 'The organization’s budget refuses paid sandboxes.',
  railway: 'The workspace is over its hard limit.',
};

/** A tool that says itself that nobody is signed in. */
const NOBODY_IN = ['amp_signed_out', 'unauthorized'];
function stateOf(account: UsageAccount, older: boolean, env: boolean): AccountState {
  const kinds = account.errors.flatMap((error) => error.kind ? [error.kind] : []);
  if (account.provider === 'unknown' || kinds.includes('newer_version')) return 'newer';
  const lost = account.errors.find(({ code }) => code === 'key_store_locked') ?? account.errors.find(({ code }) => Object.hasOwn(KEY_CODES, code));
  if (lost && account.state === 'unauthorized') return KEY_CODES[lost.code];
  // Without an optional second key the account is still read.
  if (lost && account.state !== 'blocked') return 'partly';
  if (account.state === 'unauthorized') {
    // An account without a key of its own reads a sign-in, so there is no key to make: the person signs in again.
    if (!env && (kinds.includes('missing_key') || account.errors.some(({ code }) => NOBODY_IN.includes(code)))) return 'signed-out';
    if (!env && kinds.includes('key_rejected')) return ranOut(account) ? 'sign-in-ran-out' : 'sign-in-refused';
    if (kinds.includes('missing_key')) return 'key-missing';
    if (kinds.includes('key_rejected')) return 'key-refused';
    if (kinds.includes('no_permission')) return 'not-allowed';
  }
  if (account.state === 'blocked') return 'blocked';
  if (account.state === 'partial') return 'partly';
  // Without an answer the last values stay, and the state says that they are old.
  if (kinds.length) return errors[kinds[0]][0] === 'down' && account.observedAt ? 'older' : errors[kinds[0]][0];
  if (account.errors.some(({ code }) => code.endsWith('rate_limited'))) return 'waiting';
  if (account.state === 'unavailable' && account.errors.some(({ code }) => ['claude_awaiting_snapshot', 'snapshot_read_failed'].includes(code))) return 'waiting';
  return older && account.state === 'ok' ? 'older' : STATES[account.state];
}

const periodDate = (iso: string, timeZone: string) => new Date(iso).toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric' });
/** The last day an amount covers: the end of a finished period, the provider's own time when it counts late, or today. */
function spentUntil(end: number, asOf: string | null, observedAt: string | null, zone: string, now: number): string {
  const until = asOf ? Date.parse(asOf) : now;
  if (end <= until) return periodDate(new Date(end - 1).toISOString(), zone);
  if (asOf !== observedAt) return new Date(until).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return new Date(until).toDateString() === new Date(now).toDateString() ? 'today' : periodDate(new Date(until).toISOString(), zone);
}
const periods = { day: 'Daily', week: 'Weekly', month: 'Monthly', billing: 'Each billing period', none: 'No reset', unknown: 'Period not reported' };

function figures(account: UsageAccount, measures: Measure[], history: MeasureHistory | undefined, now: number) {
  const credits: Credit[] = [], spends: Spend[] = [], caps: Cap[] = [], includes: PlanAmount[] = [];
  const service = accountService(account);
  const zone = spendZone(service);
  for (const m of measures) {
    if (m.partOf) continue;
    const parts = measures.filter((part) => part.partOf === m.id).map((part) =>
      ({ ...part, label: cleanLabel(part.label), asOf: part.asOf ?? account.observedAt }));
    const date = m.type === 'spend' && m.periodEnd ? /^through (\d{4}-\d\d-\d\d)\b/.exec(m.note ?? '')?.[1] : undefined;
    const through = isDay(date) ? date : undefined;
    const base = { id: m.id, label: cleanLabel(m.label), basis: m.basis, worked: m.basis === 'calculated',
      asOf: m.asOf ?? account.observedAt, note: through ? undefined : m.note, ...(parts.length ? { parts } : {}) };
    const series = seriesOf(history, account)?.[m.id];
    if (m.type === 'credit' || m.type === 'spend') {
      const days = graphDays(series, m, service, now);
      const past = days.map((entry) => entry.amount);
      if (m.type === 'credit') {
        const price = service === 'codex-chatgpt' && m.unit === 'credits' && m.amount > 0 ? `About ${usd(m.amount * .04)} at list price` : undefined;
        const note = [m.note, price].filter(Boolean).join(' · ');
        const value = { label: base.label, amount: m.amount, unit: m.unit, ...(note ? { note } : {}), ...(price ? { price } : {}) };
        // Older balance-only callers have no series or timing metadata.
        if (!history && m.id.startsWith('balance:') && !m.expiresAt && !m.asOf && !parts.length && !base.worked) credits.push(value);
        else credits.push({ ...base, ...value, past, days, expiresAt: m.expiresAt,
          expiresInD: m.expiresAt ? (Date.parse(m.expiresAt) - now) / DAY : undefined, earliest: m.expiryCovers === 'earliest' });
      } else {
        const { periodStart, periodEnd, amount } = m;
        // Activity covers completed UTC dates. Never count a running day, even on a later refresh.
        const at = Math.min(now, base.asOf ? Date.parse(base.asOf) : now);
        const start = periodStart ? Date.parse(periodStart) : NaN;
        const end = Math.min(periodEnd ? Date.parse(periodEnd) : NaN, Math.floor(at / DAY) * DAY);
        const fullDays = provider(service).estimates && end > start ? Math.floor((end - start) / DAY) : 0;
        spends.push({ ...base, amount, periodStart, periodEnd, fullDays, estimate: m.note === 'estimate',
          from: periodStart ? periodDate(periodStart, zone) : null,
          to: periodEnd ? through ? dayLabel(through) : spentUntil(Date.parse(periodEnd), base.asOf, account.observedAt, zone, now) : undefined, past, days });
      }
    } else if (m.type === 'budget') {
      caps.push({ ...base, limit: m.limit ?? undefined, used: m.used ?? undefined, left: m.remaining ?? undefined,
        covers: cleanLabel(m.covers), period: periods[m.period], stops: m.atLimit, resets: m.resetsAt ? day(m.resetsAt) : undefined });
    } else {
      includes.push({ ...base, unit: m.unit, included: m.included ?? undefined, left: m.remaining ?? undefined,
        endsOn: m.endsOn, renews: m.renewsAt ? day(m.renewsAt) : undefined });
    }
  }
  return { credits: credits.length ? credits : undefined, spend: spends[0], spends: spends.length ? spends : undefined,
    caps: caps.length ? caps : undefined, includes: includes.length ? includes : undefined };
}

/** The collector is in place, but its program has not run since: nothing is wrong, and there is nothing to read yet. */
const firstRun = (account: UsageAccount, collector: ConnectedProfile['collector']) => account.state === 'unavailable' && !account.observedAt
  && collector?.state === 'installed' && !collector.lastRun && account.errors.length > 0
  && account.errors.every(({ code }) => ['claude_awaiting_snapshot', 'snapshot_read_failed'].includes(code));

export function liveAccount(account: UsageAccount, history: UsageHistory | undefined, now: number,
  measures?: MeasureHistory, profile?: ConnectedProfile): Account {
  const elapsed = account.observedAt ? Math.max(0, now - Date.parse(account.observedAt)) : null;
  const readMinAgo = elapsed === null ? null : Math.floor(elapsed / 60_000);
  const staleAfterMs = account.staleAfterMs ?? 300_000;
  const credentials = Object.fromEntries(Object.entries(profile?.credentials ?? {})
    .filter(([slot, value]) => credentialEnvAllowed(account.provider, value, slot)));
  const variables = Object.values(credentials);
  const slots = Object.keys(profile?.storedKeys ?? {});
  const kept = slots.length > 0 || account.errors.some(({ code, message }) => Object.hasOwn(KEY_CODES, code) || message?.endsWith(REPLACE));
  // Refused when its key was to be copied. The last read can still be good for a while, so it counts only until a later one.
  const refusedAt = variables.length ? here.refused.get(account.id) : undefined;
  const uncopied = refusedAt !== undefined && !(account.observedAt && Date.parse(account.observedAt) > refusedAt);
  const env = variables.length > 0 || kept || account.errors.some(({ message }) => message?.endsWith(RESTART)) || profile?.apiKeyConfigured || provider(account.provider).signIn === 'env-key';
  const waitsFor = firstRun(account, profile?.collector) ? programOf(account.provider) : undefined;
  const state = uncopied ? 'key-refused' : waitsFor ? 'waiting' : stateOf(account, elapsed !== null && elapsed >= Math.max(3_600_000, staleAfterMs), env);
  const newer = state === 'newer';
  const id = newer ? 'unknown' : account.service ?? loginService.get(profile?.login ?? '') ?? account.provider;
  const name = cleanLabel(accountName(account));
  const reasons = [...new Set(account.errors.map((error) => {
    if (Object.hasOwn(KEY_CODES, error.code)) return profile ? lostText(error.code) : error.message;
    if (!error.kind || ['signed-out', 'sign-in-refused', 'sign-in-ran-out'].includes(state)) return error.message;
    return kept && keptText(error.kind, id, account, !!profile) || errorText(error.kind, id, error.message);
  }))];
  if (state === 'blocked' && blocked[id]) reasons.unshift(blocked[id]);
  if (state === 'older' && account.state === 'ok') {
    const started = account.windows.some((window) => window.resetsAt && Date.parse(window.resetsAt) <= now);
    reasons.unshift(`${isSnapshotAccount(account) ? 'These are the values from the last time the tool ran' : 'These are the last values Subset read'}, ${ago(readMinAgo)}.${started ? ' Some of these quotas have started again since.' : ''}`);
  }
  const failed = account.errors.find((error) => error.kind)?.kind;
  const says = uncopied ? `${provider(id).name} no longer accepts this key, so it wasn’t copied. Paste a new one.` : failed && !kept && state === errors[failed][0] && variables.length === 1 ? keyText(failed, provider(id).name, variables[0], !!account.observedAt) : undefined;
  if (waitsFor) reasons.splice(0, reasons.length, 'Restart it and send one message; the numbers then appear here.');
  else if (says) reasons.splice(0, reasons.length, says);
  else if (state === 'older' && account.state !== 'ok') reasons.push('These are its last values.');
  const quota = newer ? [] : quotas(account, history, now);
  const readings = newer ? [] : measuresOf(account);
  const missing: MissingMeasure[] = newer ? [] : [...(account.missing ?? [])];
  const unknownQuota = !quota.length && state === 'partly' && !missing.length && !readings.length && provider(id).supports.includes('quota');
  if (unknownQuota) missing.push({ measure: 'quota', reason: 'unknown' });
  const problem = state === 'partly' ? partText(missing) || reasons.join(' ') : reasons.join(' ') || partText(missing);
  const gaps = Object.fromEntries(missing.map((item) => [measureKind(item.measure), item.reason]));
  const defaultLogin = profile ? profile.current || profile.defaultClaude : account.id === 'current' || account.id === 'claude_default';
  const banked = newer ? null : account.resetCredits;
  // The first key reads the account. An optional second one can be kept in another way.
  const byKey = slots.includes(provider(account.provider).credentials[0]?.slot);
  return {
    id: account.id, provider: id, name, state, usage: { ...account, measures: readings },
    observedAt: newer ? null : account.observedAt, readMinAgo: newer ? null : readMinAgo, staleAfterMs,
    stale: !newer && elapsed !== null && elapsed >= staleAfterMs, nextReadAt: newer ? undefined : account.nextReadAt ?? undefined,
    who: !newer && account.label.trim() && account.email !== name ? account.email ?? undefined : undefined,
    plan: !newer && account.plan ? planName(cleanLabel(account.plan)) : undefined,
    tag: !newer && defaultLogin ? 'Default' : undefined,
    alsoIn: !newer && (account.alsoIn?.length || id !== account.provider)
      ? [...new Set([...(id !== account.provider ? [account.provider] : []), ...(account.alsoIn ?? [])])] : undefined,
    profile: newer || !profile ? undefined : { ...profile, credentials: variables.length ? credentials : undefined },
    collector: newer ? undefined : profile?.collector,
    source: { method: byKey ? 'key' : env ? 'env' : 'signin',
      value: newer ? '' : byKey ? [here.words.store, ...variables].join(' and ') : variables.join(', ') || account.source },
    credentials: !newer && variables.length ? credentials : undefined,
    keys: !newer && slots.length ? profile?.storedKeys : undefined, scope: newer ? undefined : profile?.scope,
    problem: state === 'ok' || newer ? undefined : problem || undefined,
    waitsFor, why: state === 'ok' || newer ? undefined : shortWhy(account, state, id, missing, profile),
    banked: banked?.availableCount || undefined, bankedUntil: banked?.earliestExpiry ? day(banked.earliestExpiry) : undefined,
    bankedList: banked?.credits?.map((credit, index) => ({ name: cleanLabel(credit.title || `Reset ${index + 1}`),
      granted: credit.grantedAt ? day(credit.grantedAt) : undefined, expires: credit.expiresAt ? day(credit.expiresAt) : undefined,
      at: credit.expiresAt ? Date.parse(credit.expiresAt) : Infinity })).sort((a, b) => a.at - b.at).map(({ at: _, ...credit }) => credit),
    hidden: account.hidden, pinned: account.pinned, sameAsId: account.sameAs,
    quota: quota.length ? quota : undefined, gaps: missing.length ? gaps : undefined, missing,
    measuresLeftOut: newer ? 0 : account.measuresLeftOut ?? 0, unknown: unknownQuota ? reasons[0] : undefined,
    ...figures(account, readings, measures, now),
  };
}

/** Pass a status already read at the host boundary. Profiles are local to the dashboard. */
export function liveAccounts(status: UsageStatus, history?: UsageHistory, now = Date.now(), measures?: MeasureHistory,
  profiles: ConnectedProfile[] = [], leftOut = 0) {
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const accounts = status.accounts.flatMap((item) => {
    // Older harness failures can omit service. Keep actionable errors and all marked accounts.
    const entry = liveAccount(item, history, now, measures, byId.get(item.id));
    if (!hasPage(entry.provider) && !item.hidden && !item.pinned && item.state === 'ok' && unread(entry) && !entry.profile) return [];
    return [entry];
  });
  const visible = accounts.filter((item) => !item.hidden);
  const all = new Map(accounts.map((item) => [item.id, item.name]));
  for (const item of accounts) if (item.hidden && item.sameAsId) item.sameAs = all.get(item.sameAsId);
  const first = new Map(visible.map((item) => [item.id, item]));
  for (const item of visible) {
    if (!item.sameAsId) continue;
    const original = first.get(item.sameAsId);
    if (!original) first.set(item.sameAsId, item);
    // The copy whose key still works is the one that counts.
    else if (original !== item && outdated(original) && !outdated(item)) {
      first.set(item.sameAsId, item).set(item.id, item);
      original.sameAs = item.name;
      original.sameAsId = original.usage.sameAs = item.id;
      item.sameAs = item.sameAsId = item.usage.sameAs = undefined;
      continue;
    }
    item.sameAs = original?.name;
    item.sameAsId = item.usage.sameAs = original?.id;
  }
  return { accounts, visible, hiddenOnes: accounts.length - visible.length, leftOut, newer: leftOut + status.accounts.length - accounts.length };
}

/** Entry point for an untrusted status, including a message from a host. */
export function readDashboard(value: unknown, history?: UsageHistory, now = Date.now(), measures?: MeasureHistory, profiles?: ConnectedProfile[]) {
  const read = readUsageStatus(value);
  return read && liveAccounts(read.status, history, now, measures, profiles, read.leftOut);
}
