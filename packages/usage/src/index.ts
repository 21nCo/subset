import { catalog } from './providers/catalog.js';
import { cleanLabel, hasNewMeasure, isErrorKind, isMeasures, isMissingMeasure, isTime, measuresOf,
  type ErrorKind, type Measure, type MissingMeasure } from './measures.js';
export type { ErrorKind, MissingReason, Measure, MissingMeasure, SpendDay } from './measures.js';

export const USAGE_SCHEMA_VERSION = 1 as const;
export const USAGE_VIEW_ID = 'subset.usage.dashboard@1' as const;

export const USAGE_PROVIDERS = ['codex-chatgpt', 'claude-code', 'antigravity', 'cursor', 'cursor-local', 'factory-droid', 'amp', 'devin', 'pi', 'opencode', 'omp', 'hermes',
  'openrouter', 'vercel-ai-gateway', 'vercel', 'xai', 'depot', 'boat', 'instabox', 'digitalocean', 'railway', 'gamma', 'manus'] as const;
export type KnownUsageProvider = (typeof USAGE_PROVIDERS)[number];
/** Only for display when a stored account or an incoming status needs a newer version. */
export type UsageProvider = KnownUsageProvider | 'unknown';
/** Longest account label the status contract accepts; readers trim to it. */
export const MAX_ACCOUNT_LABEL = 80;
/** Trims to the contract's UTF-16 length without leaving half of a surrogate pair. */
export const accountLabel = (value: string): string => {
  const cut = value.slice(0, MAX_ACCOUNT_LABEL);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};
/** Agent harnesses that read another service's subscription through a login they store. */
export const HARNESS_PROVIDERS: readonly UsageProvider[] = ['pi', 'opencode', 'omp', 'hermes'];

/**
 * Whether a provider may read its key from this variable. The value is sent to the provider, so the
 * name must include the provider's own name as a word (`CURSOR_TEAM_KEY`, `WORK_AMP_KEY`); any other
 * variable, such as `GITHUB_TOKEN`, holds a secret for somebody else.
 */
export function credentialEnvAllowed(provider: UsageProvider, name: unknown, slot?: string): boolean {
  if (provider === 'unknown' || !Object.hasOwn(catalog, provider)) return false;
  const fields = catalog[provider].credentials;
  const field = slot === undefined ? fields[0] : fields.find((field) => field.slot === slot);
  const words = field?.envWords;
  if (field?.slot === 'team' && typeof name === 'string' && /(^|_)AI_GATEWAY(_|$)/i.test(name)) return false;
  return !!words && typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) && new RegExp(`(^|_)(${words})(_|$)`, 'i').test(name);
}

export const CODEX_LIMIT_REASONS = [
  'rate_limit_reached', 'workspace_owner_credits_depleted', 'workspace_member_credits_depleted',
  'workspace_owner_usage_limit_reached', 'workspace_member_usage_limit_reached',
] as const;
export type CodexLimitReason = typeof CODEX_LIMIT_REASONS[number];

export interface UsageWindow {
  limitId: string;
  label: string;
  kind: 'provider-reported-quota';
  usedPercent: number | null;
  usedKind?: 'provider-reported-quota' | 'calculated-estimate';
  remainingPercent: number | null;
  remainingKind: 'calculated-estimate' | 'provider-reported-quota';
  durationMinutes: number | null;
  resetsAt: string | null;
  asOf?: string;
}

export interface UsageAccount {
  id: string;
  label: string;
  provider: UsageProvider;
  /** For harness accounts, the service whose subscription the quota belongs to. */
  service?: KnownUsageProvider;
  /** Other harnesses signed in to this same account; their cards are merged into this one. */
  alsoIn?: KnownUsageProvider[];
  source: string;
  plan: string | null;
  /** Host-internal ChatGPT workspace ID, used only to match the same login across harnesses; hosts remove it before rendering or returning status. */
  workspaceId?: string;
  /** Sign-in email when the provider's local tool reports one. Omitted from the agent text fallback. */
  email?: string | null;
  observedAt: string | null;
  state: 'ok' | 'partial' | 'blocked' | 'unauthorized' | 'unavailable' | 'unsupported';
  windows: UsageWindow[];
  resetCredits: {
    availableCount: number;
    earliestExpiry: string | null;
    /** Available credits, when the provider lists them. Opaque credit IDs are never included. */
    credits?: Array<{ title: string | null; description: string | null; grantedAt: string | null; expiresAt: string | null }>;
  } | null;
  ordinaryUsageAllowed?: boolean | null;
  limitAccess?: Array<{
    limitId: string;
    label: string;
    rateLimitReachedType: CodexLimitReason | null;
    spendControlReached: boolean | null;
  }>;
  spend?: {
    kind: 'provider-reported-spend';
    /** Heading such as "Extra usage"; hosts show a generic heading when absent. */
    label?: string;
    currency: 'USD';
    used: number | null;
    limit: number | null;
    includedUsed: number | null;
    periodStart: string | null;
    periodEnd: string | null;
  };
  /** Prepaid credit or allowance reported by the provider, such as Factory's extra usage balance. */
  balances?: Array<{ kind: 'provider-reported-balance' | 'provider-reported-amount'; currency: 'USD' | 'credits'; amount: number; label: string; note?: string }>;
  measures?: Measure[];
  measuresLeftOut?: number;
  missing?: MissingMeasure[];
  staleAfterMs?: number;
  nextReadAt?: string | null;
  sameAs?: string;
  hidden?: true;
  pinned?: true;
  errors: Array<{ code: string; message: string; kind?: ErrorKind }>;
}

export interface UsageStatus {
  schemaVersion: typeof USAGE_SCHEMA_VERSION;
  viewId: typeof USAGE_VIEW_ID;
  generatedAt: string;
  accounts: UsageAccount[];
  localSignInsOff?: true;
}

export interface UsageProfile {
  id: string;
  label: string;
  codexHome: string;
  provider?: 'codex-chatgpt';
  managed?: boolean;
}

export interface SnapshotProfile {
  id: string;
  label: string;
  provider: 'claude-code' | 'antigravity';
  snapshotFile: string;
}

export interface CursorProfile {
  id: string;
  label: string;
  provider: 'cursor';
  credentialEnv: string;
  cursorUserId: string;
}

export interface FactoryDroidProfile {
  id: string;
  label: string;
  provider: 'factory-droid';
  factoryHome: string;
  credentialEnv?: string;
}

export type ProviderProfile = UsageProfile | SnapshotProfile | CursorProfile | FactoryDroidProfile;

// Split rather than one pattern, so validation stays linear on any input.
const emailPart = /^[^\s@<>()\x00-\x1f.]+$/;
export const isEmail = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 254) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const local = value.slice(0, at).split('.');
  const domain = value.slice(at + 1).split('.');
  return domain.length >= 2 && [...local, ...domain].every((part) => emailPart.test(part));
};

const record = (item: unknown): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item);
const text = (item: unknown, max = 160): item is string => typeof item === 'string' && item.length <= max;
const date = (item: unknown) => item === null || isTime(item);
const accountId = (item: unknown): item is string => text(item, 64) && /^[a-zA-Z0-9_-]+$/.test(item);
const provider = (item: unknown): item is KnownUsageProvider => USAGE_PROVIDERS.includes(item as KnownUsageProvider);
const states = ['ok', 'partial', 'blocked', 'unauthorized', 'unavailable', 'unsupported'];
const maxAccounts = 50;
// postMessage can carry sparse arrays. Array.every would skip the missing entries.
const list = (value: unknown, max: number): value is unknown[] =>
  Array.isArray(value) && value.length <= max && !value.includes(undefined);

function isFrame(value: unknown): value is Omit<UsageStatus, 'accounts'> & { accounts: unknown[] } {
  return record(value) && value.schemaVersion === USAGE_SCHEMA_VERSION && value.viewId === USAGE_VIEW_ID
    && isTime(value.generatedAt) && Array.isArray(value.accounts);
}

function isAccount(account: unknown): account is UsageAccount {
  const amount = (item: unknown) => item === null || (typeof item === 'number' && Number.isFinite(item) && item >= 0);
  const percent = (item: unknown) => amount(item) && (item === null || (item as number) <= 100);
  const metricKind = (item: unknown) => item === 'provider-reported-quota' || item === 'calculated-estimate';
  if (!record(account) || !accountId(account.id) || !text(account.label, MAX_ACCOUNT_LABEL)
    || !text(account.source) || !(account.plan === null || text(account.plan, 80)) || !date(account.observedAt)
    || !text(account.state, 32) || !states.includes(account.state)
    || !list(account.windows, 100) || !list(account.errors, 20)) return false;
  if (!provider(account.provider) && !(account.provider === 'unknown' && account.state === 'unsupported'
    && account.errors.some((error) => record(error) && error.kind === 'newer_version'))) return false;
  if (account.service !== undefined && !provider(account.service)) return false;
  if (account.alsoIn !== undefined && !(list(account.alsoIn, 10) && account.alsoIn.every(provider))) return false;
  if (!(account.email === undefined || account.email === null || (text(account.email, 254) && isEmail(account.email)))) return false;
  if (account.measures !== undefined && !isMeasures(account.measures)) return false;
  if (account.measuresLeftOut !== undefined && !(Number.isSafeInteger(account.measuresLeftOut) && (account.measuresLeftOut as number) >= 0)) return false;
  if (account.missing !== undefined && !(list(account.missing, 30) && account.missing.every(isMissingMeasure))) return false;
  if (account.staleAfterMs !== undefined && !(Number.isSafeInteger(account.staleAfterMs) && (account.staleAfterMs as number) > 0)) return false;
  if (account.nextReadAt !== undefined && !date(account.nextReadAt)) return false;
  if (account.sameAs !== undefined && (!accountId(account.sameAs) || account.sameAs === account.id)) return false;
  if ((account.hidden !== undefined && account.hidden !== true) || (account.pinned !== undefined && account.pinned !== true)) return false;
  const windows = new Set<string>();
  if (!account.windows.every((window) => {
    if (!record(window) || !text(window.limitId) || !text(window.label) || window.kind !== 'provider-reported-quota'
      || !percent(window.usedPercent) || !percent(window.remainingPercent)
      || !(window.usedKind === undefined || metricKind(window.usedKind)) || !metricKind(window.remainingKind)
      || !amount(window.durationMinutes) || !date(window.resetsAt)
      || (window.asOf !== undefined && !isTime(window.asOf))) return false;
    const key = JSON.stringify([window.limitId, window.label]);
    if (windows.has(key)) return false;
    windows.add(key);
    return true;
  })) return false;
  if (!account.errors.every((error) => record(error) && text(error.code, 80) && text(error.message, 500)
    && (error.kind === undefined || isErrorKind(error.kind)))) return false;
  if (!(account.ordinaryUsageAllowed === undefined || account.ordinaryUsageAllowed === null || typeof account.ordinaryUsageAllowed === 'boolean')) return false;
  if (account.limitAccess !== undefined) {
    if (!list(account.limitAccess, 50)) return false;
    const limits = new Set<string>();
    if (!account.limitAccess.every((limit) => {
      if (!record(limit) || !text(limit.limitId) || !text(limit.label) || limits.has(limit.limitId)
        || !(limit.rateLimitReachedType === null || (typeof limit.rateLimitReachedType === 'string' && CODEX_LIMIT_REASONS.includes(limit.rateLimitReachedType as CodexLimitReason)))
        || !(limit.spendControlReached === null || typeof limit.spendControlReached === 'boolean')) return false;
      limits.add(limit.limitId);
      return true;
    })) return false;
  }
  if (!(account.balances === undefined || (list(account.balances, 10) && account.balances.every((balance) => record(balance)
    && (balance.kind === 'provider-reported-balance' || balance.kind === 'provider-reported-amount')
    && (balance.currency === 'USD' || balance.currency === 'credits') && Number.isFinite(balance.amount)
    && (balance.kind === 'provider-reported-balance' || amount(balance.amount))
    && text(balance.label, 80) && (balance.note === undefined || text(balance.note, 160)))))) return false;
  const credits = account.resetCredits;
  const validCredit = (credit: unknown) => record(credit) && (credit.title === null || text(credit.title, 120))
    && (credit.description === null || text(credit.description, 300)) && date(credit.grantedAt) && date(credit.expiresAt);
  if (credits !== null && (!record(credits) || !Number.isInteger(credits.availableCount)
    || (credits.availableCount as number) < 0 || !date(credits.earliestExpiry)
    || !(credits.credits === undefined || (list(credits.credits, 20) && credits.credits.every(validCredit))))) return false;
  const spend = account.spend;
  return spend === undefined || (record(spend) && spend.kind === 'provider-reported-spend' && spend.currency === 'USD' && (spend.label === undefined || text(spend.label, 60))
    && amount(spend.used) && amount(spend.limit) && amount(spend.includedUsed) && date(spend.periodStart) && date(spend.periodEnd));
}

export function isUsageStatus(value: unknown): value is UsageStatus {
  if (!isFrame(value) || value.accounts.length > maxAccounts) return false;
  const ids = new Set<string>();
  for (const account of value.accounts) {
    if (!isAccount(account) || ids.has(account.id)) return false;
    ids.add(account.id);
  }
  return true;
}

function unreadableAccount(account: Record<string, unknown>, id: string): UsageAccount {
  const known = provider(account.provider) ? account.provider : 'unknown';
  const newerProvider = (value: unknown) => typeof value === 'string' && !provider(value);
  const newer = known === 'unknown' || newerProvider(account.service)
    || (Array.isArray(account.alsoIn) && account.alsoIn.slice(0, 10).some(newerProvider))
    || (typeof account.state === 'string' && !states.includes(account.state))
    || (Array.isArray(account.measures) && account.measures.slice(0, 30).some(hasNewMeasure))
    || (Array.isArray(account.missing) && account.missing.slice(0, 30).some(hasNewMeasure));
  const kind = newer ? 'newer_version' : 'bad_answer';
  return {
    id, label: typeof account.label === 'string' ? cleanLabel(account.label) : '',
    provider: newer ? 'unknown' : known, state: newer ? 'unsupported' : 'unavailable',
    source: 'Usage status', plan: null, observedAt: null, windows: [], resetCredits: null,
    ...(account.hidden === true ? { hidden: true } : {}), ...(account.pinned === true ? { pinned: true } : {}),
    errors: [{ code: kind, kind, message: newer ? 'Needs a newer Subset' : 'Could not read this account.' }],
  };
}

/** A newer host can send a mix of familiar and unfamiliar accounts in the same frame. */
export function readUsageStatus(value: unknown): { status: UsageStatus; leftOut: number } | null {
  if (!isFrame(value)) return null;
  const accounts: UsageAccount[] = [];
  const ids = new Set<string>();
  for (const account of value.accounts.slice(0, maxAccounts)) {
    if (!record(account) || !accountId(account.id) || ids.has(account.id)) continue;
    ids.add(account.id);
    accounts.push(isAccount(account) ? account : unreadableAccount(account, account.id));
  }
  const { schemaVersion, viewId, generatedAt } = value;
  const status: UsageStatus = { schemaVersion, viewId, generatedAt, accounts,
    ...(value.localSignInsOff === true ? { localSignInsOff: true } : {}) };
  return { status, leftOut: value.accounts.length - accounts.length };
}

export function createUsageStatus(accounts: UsageAccount[], now = new Date()): UsageStatus {
  return { schemaVersion: USAGE_SCHEMA_VERSION, viewId: USAGE_VIEW_ID, generatedAt: now.toISOString(), accounts };
}

const defaultStaleMs = 5 * 60_000;
export function usageFreshness(observedAt: string | null, now = Date.now(), staleAfterMs = defaultStaleMs): 'No observation' | 'Stale' | 'Current' {
  if (!observedAt || !Number.isFinite(Date.parse(observedAt))) return 'No observation';
  return now - Date.parse(observedAt) > staleAfterMs ? 'Stale' : 'Current';
}

function ageText(ms = defaultStaleMs): string {
  const unit = ms % 3_600_000 === 0 ? 'hour' : ms % 60_000 === 0 ? 'minute' : 'second';
  const count = ms / (unit === 'hour' ? 3_600_000 : unit === 'minute' ? 60_000 : 1000);
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

const creditText = (amount: number, unit: 'USD' | 'credits') => {
  const value = unit === 'USD' ? `USD ${Math.abs(amount).toFixed(2)}` : `${Math.abs(amount)} credits`;
  return amount < 0 ? `${value} owed` : value;
};

function measureText(measure: Measure): string {
  const { label, unit, note, asOf, basis, partOf } = measure;
  const amount = (value: number) => unit === 'USD' ? `USD ${value}` : `${value} ${unit}`;
  const details: string[] = [];
  switch (measure.type) {
    case 'credit':
      details.push(creditText(measure.amount, measure.unit));
      if (measure.expiresAt) details.push(`${measure.expiryCovers === 'earliest' ? 'the earliest credits expire on' : 'expires'} ${measure.expiresAt}`);
      break;
    case 'spend':
      details.push(`${amount(measure.amount)} spent`);
      if (measure.periodStart) details.push(`from ${measure.periodStart}`);
      if (measure.periodEnd) details.push(`to ${measure.periodEnd}`);
      break;
    case 'budget':
      if (measure.limit !== null) details.push(`limit ${amount(measure.limit)}`);
      if (measure.used !== null) details.push(`${amount(measure.used)} used`);
      if (measure.remaining !== null) details.push(`${amount(measure.remaining)} remaining`);
      if (measure.covers) details.push(`covers ${measure.covers}`);
      if (measure.period !== 'unknown' && measure.period !== 'none') details.push(`period ${measure.period}`);
      if (measure.resetsAt) details.push(`resets ${measure.resetsAt}`);
      if (measure.atLimit !== 'unknown') details.push(measure.atLimit === 'message' ? 'alert only' : 'stops usage at the cap');
      break;
    case 'entitlement':
      if (measure.included !== null) details.push(`${amount(measure.included)} included`);
      if (measure.remaining !== null) details.push(`${amount(measure.remaining)} remaining`);
      if (measure.renewsAt) details.push(`renews ${measure.renewsAt}`);
      if (measure.endsOn) details.push(`ends on ${measure.endsOn}`);
  }
  if (partOf) details.push(`part of ${partOf}`);
  if (asOf) details.push(`as of ${asOf}`);
  if (note) details.push(note);
  return `${label}: ${details.join(', ')} (${basis})`;
}

function amountsText(account: UsageAccount): string[] {
  const measures = measuresOf(account);
  if (account.measures) return measures.map(measureText);
  // Retain the original wording and order for old statuses, including non-numeric allowances.
  const lines: string[] = [];
  if (account.spend) {
    const spend = measures.find((measure) => measure.id === 'spend');
    const budget = measures.find((measure) => measure.id === 'budget');
    const limit = budget?.type === 'budget' ? budget.limit : null;
    if (account.provider === 'cursor-local' && account.spend.label === 'Included usage') {
      const used = account.spend.used;
      if (used !== null) lines.push(`Included usage: USD ${used} used${limit === null ? '' : ` of USD ${limit} limit`}`);
    } else {
      const used = spend?.type === 'spend' ? spend.amount : 'unknown';
      lines.push(`USD ${used} on-demand spend${limit === null ? '; limit unavailable' : ` of ${limit} limit`}; spending cap is not remaining subscription quota`);
    }
  }
  const balances = measures.filter((measure) => measure.id.startsWith('balance:'));
  for (const balance of account.balances ?? []) {
    if (balance.note === 'Unlimited') { lines.push(`${balance.label}: unlimited`); continue; }
    const entry = balances.shift();
    if (entry?.type === 'credit' || entry?.type === 'spend') {
      lines.push(`${entry.label}: ${creditText(entry.amount, entry.unit)}${entry.note ? ` (${entry.note})` : ''}`);
    }
  }
  return lines;
}

/** An account of a tool reads the sign-in on the computer, unless it names a key: the message about that key then says so. */
const readBySignIn = ({ provider, errors }: UsageAccount) => provider !== 'unknown' && catalog[provider].signIn !== 'env-key'
  && !errors.some(({ message }) => /Check the key and (?:restart Subset|replace it here)\.$/.test(message));

/** The saved access of a sign-in ran out, and its tool renews it when it is opened. `maybe`: it was not accepted, and nothing here says whether it ran out or was refused. */
export function ranOut({ errors }: Pick<UsageAccount, 'errors'>): 'yes' | 'maybe' | null {
  const codes = errors.map(({ code }) => code);
  if (codes.some((code) => /^(?:(?:claude|cursor|factory)_token|stored_login)_expired$/.test(code))) return 'yes';
  return codes.some((code) => /^(?:(?:claude|cursor|factory)_sign_in|stored_login)_unclear$/.test(code)) ? 'maybe' : null;
}

export function usageText(status: UsageStatus, now = new Date()): string {
  if (status.accounts.length === 0) return 'No usage accounts are configured.';
  const visible = status.accounts.filter((account) => !account.hidden);
  const lines = visible.map((account) => {
    const windows = account.windows.map((window) => `${window.label}: ${window.remainingPercent === null ? 'remaining unknown' : `${window.remainingKind === 'calculated-estimate' ? '~' : ''}${window.remainingPercent}% remaining (${window.remainingKind === 'calculated-estimate' ? 'calculated from provider-reported usage' : 'provider-reported quota'})`}, resets ${window.resetsAt ?? 'unavailable'}`);
    const errors = account.errors.map((error) => `${error.code}${error.kind && error.kind !== error.code ? ` (${error.kind})` : ''}: ${error.message}`);
    const permission = account.ordinaryUsageAllowed === undefined ? '' : `ordinary included usage ${account.ordinaryUsageAllowed === null ? 'permission unavailable' : account.ordinaryUsageAllowed ? 'allowed by provider' : 'blocked by provider (quota percentages do not override this denial)'}`;
    const limits = (account.limitAccess ?? []).map((limit) => `${limit.label}: reached-limit reason ${limit.rateLimitReachedType ?? 'unavailable'}; spend control ${limit.spendControlReached === null ? 'unavailable' : limit.spendControlReached ? 'reached' : 'not reached'}`);
    const freshness = account.observedAt && account.state === 'unauthorized'
      ? account.errors.some(({ code, kind }) => code === 'key_rejected' || kind === 'key_rejected') ? readBySignIn(account) ? ranOut(account) ? 'Sign-in ran out' : 'Sign-in refused' : 'Key refused' : 'Last known'
      : usageFreshness(account.observedAt, now.getTime(), account.staleAfterMs);
    const stale = freshness === 'Stale' ? ` (older than ${ageText(account.staleAfterMs)})` : '';
    const snapshot = /status-line snapshot/.test(account.source) ? '; last collected CLI snapshot, not a live provider read' : '';
    const missing = (account.missing ?? []).map(({ measure, reason, note }) => `${measure}: ${note ?? reason.replaceAll('_', ' ')}`);
    const details = [permission, ...limits, ...windows, ...amountsText(account), ...missing,
      account.measuresLeftOut && `${account.measuresLeftOut} measures left out`,
      account.sameAs && !status.accounts.some((item) => item.id === account.sameAs && item.hidden) && `same as ${account.sameAs}`,
      ...errors, account.nextReadAt && `next try not before ${account.nextReadAt}`];
    return `${account.label || `${account.provider} account`} (${account.provider}; ${account.state}; source ${account.source}; observed ${account.observedAt ?? 'never'}; ${freshness}${stale}${snapshot}): ${details.filter(Boolean).join('; ') || 'usage unavailable'}`;
  });
  const hidden = status.accounts.length - visible.length;
  if (hidden) lines.push(`${hidden} account${hidden === 1 ? '' : 's'} hidden.`);
  return lines.join('\n');
}

export function agentUsageResult(status: UsageStatus) {
  // Host-internal fields never reach an agent, even if a host forgot to remove them.
  const { schemaVersion, viewId, generatedAt } = status;
  const accounts = status.accounts.map((account) => {
    const { workspaceId, retryAfterMs, identity, spendDays, ...rest } = account as UsageAccount & {
      retryAfterMs?: number; identity?: string; spendDays?: unknown;
    };
    return { ...rest, errors: rest.errors.map(({ code, message, kind }) => ({ code, message, ...(kind ? { kind } : {}) })) };
  });
  const structuredContent: UsageStatus = { schemaVersion, viewId, generatedAt, accounts,
    ...(status.localSignInsOff === true ? { localSignInsOff: true } : {}) };
  return { structuredContent, text: usageText(structuredContent), viewId: USAGE_VIEW_ID };
}
