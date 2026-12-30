import { HARNESS_PROVIDERS, type UsageAccount, type UsageProvider, type UsageWindow } from '../index.js';
import { catalog, type ProviderInfo } from '../providers/catalog.js';
import { sumSpend, type Base, type Measure as Reading, type MissingMeasure, type MissingReason } from '../measures.js';
import type { ConnectedProfile, StoredKey } from './client.js';
import { here } from './place.js';
import { agoText, compactDuration, paceText, usedTone, windowPace } from '../present.js';
export type Category = ProviderInfo['category'];
export type Measure = 'quota' | 'credit' | 'spend' | 'cap' | 'plan';
/** `key` is a pasted key that this computer keeps. `env` names a variable. */
export type Method = 'key' | 'env' | 'signin';
export type AccountState = 'loading' | 'ok' | 'partly' | 'older' | 'waiting' | 'blocked' | 'key-missing' | 'key-locked' | 'key-unread' | 'key-refused' | 'sign-in-refused' | 'sign-in-ran-out' | 'not-allowed' | 'id-not-found' | 'other-plan' | 'down' | 'newer' | 'signed-out' | 'no-reading';
export type Gap = MissingReason;
export type Tone = 'good' | 'warn' | 'bad' | 'muted';

export const CATEGORIES: Array<{ id: Category; name: string; short: string }> = [
  { id: 'coding', name: 'AI coding passes', short: 'Coding' },
  { id: 'sandbox', name: 'Sandboxes and CI', short: 'Sandboxes' },
  { id: 'hosting', name: 'Hosting and cloud', short: 'Hosting' },
  { id: 'ai', name: 'AI platforms', short: 'AI platforms' },
  { id: 'saas', name: 'Other SaaS', short: 'SaaS' },
];
export const MEASURES: Record<Measure, string> = { quota: 'Quota', credit: 'Credits', spend: 'Spend', cap: 'Budget', plan: 'Plan includes' };

export const measureKind = (type: MissingMeasure['measure']): Measure =>
  type === 'budget' ? 'cap' : type === 'entitlement' ? 'plan' : type;

export interface Provider extends Omit<ProviderInfo, 'id'> {
  id: UsageProvider;
  supports: Measure[];
  methods: Method[];
  reads: string;
  needs: Partial<Record<Measure, string>>;
  reportsDays: boolean;
  estimates: boolean;
}

// Only spend drawn entirely from the displayed balance can predict its end.
const dailySpend: Partial<Record<UsageProvider, { zone: 'UTC' | 'America/Los_Angeles'; estimates: boolean }>> = {
  openrouter: { zone: 'UTC', estimates: true },
  vercel: { zone: 'America/Los_Angeles', estimates: false },
};
export const spendZone = (id: UsageProvider) => dailySpend[id]?.zone ?? 'UTC';

/** These give the name of the plan without a measure of what it includes. */
const PLAN_NAMES = new Set<string>(['codex-chatgpt', 'claude-code', 'cursor-local', 'devin', 'opencode']);
/** How Subset reads an account, where the tool behind it has a name of its own. */
const READS: Partial<Record<UsageProvider, string>> = {
  'codex-chatgpt': 'the Codex CLI sign-in', 'claude-code': 'the Claude Code status line', antigravity: 'the Antigravity CLI status line',
};

function describe(info: ProviderInfo): Provider {
  const { id, offers, credentials, signIn } = info;
  const supports: Measure[] = [];
  const needs: Provider['needs'] = {};
  for (const type of Object.keys(offers) as Array<keyof typeof offers>) {
    const kind = measureKind(type);
    if (offers[type] !== 'no') supports.push(kind);
    if (offers[type] === 'part') needs[kind] = 'Some accounts';
  }
  if (PLAN_NAMES.has(id) && !supports.includes('plan')) supports.push('plan');
  if (id === 'railway') Object.assign(needs, { credit: 'Not yet', spend: 'Not yet', cap: 'Not yet' });
  if (id === 'openrouter') needs.spend = 'Activity permission';
  if (id === 'depot') needs.plan = 'Yearly contract';
  if (credentials.length > 1) needs.cap = 'Second key';
  const methods: Method[] = credentials.length ? ['key'] : [];
  if (signIn !== 'env-key') methods.push('signin');
  const reads = READS[id] ?? { 'env-key': `the ${info.name} usage API`, 'local-login': 'the local sign-in', cli: 'the CLI sign-in', snapshot: 'the CLI status line' }[signIn];
  // The tool keeps its own name; what has a quota is its Go plan.
  return { ...info, name: id === 'opencode' ? loginName('opencode-go') : info.name, supports, methods, needs, reads, reportsDays: !!dailySpend[id], estimates: dailySpend[id]?.estimates ?? false };
}

/** The order of the cards, the filters and the lists. */
const PLACE: UsageProvider[] = ['codex-chatgpt', 'claude-code', 'cursor-local', 'antigravity', 'factory-droid', 'amp', 'devin', 'opencode',
  'depot', 'boat', 'instabox', 'vercel', 'railway', 'digitalocean', 'openrouter', 'vercel-ai-gateway', 'xai', 'gamma', 'manus'];
const placeOf = (id: UsageProvider) => PLACE.includes(id) ? PLACE.indexOf(id) : PLACE.length;
export const PROVIDERS = Object.values(catalog).map(describe).sort((a, b) => placeOf(a.id) - placeOf(b.id));
/** A tool that keeps logins, by its own name. */
export const toolName = (id: string) => (catalog as Record<string, ProviderInfo | undefined>)[id]?.name ?? id;
// Stored logins belong under their service. Only OpenCode also has a plan of its own.
export const hasPage = (id: UsageProvider) => !HARNESS_PROVIDERS.includes(id) || id === 'opencode';
export const setupProviders = PROVIDERS.filter((item) => hasPage(item.id));
const unknown: Provider = {
  id: 'unknown', name: 'Needs a newer Subset', mark: '?', category: 'saas', signIn: 'cli',
  credentials: [], offers: { quota: 'no', credit: 'no', spend: 'no', budget: 'no', entitlement: 'no' },
  supports: [], methods: [], needs: {}, reads: '', reportsDays: false, estimates: false,
};
const byId = new Map<string, Provider>(PROVIDERS.map((item) => [item.id, item]));
export const provider = (id: string): Provider => byId.get(id) ?? unknown;
export const loginService = new Map<string, UsageProvider>([['chatgpt', 'codex-chatgpt'], ['claude', 'claude-code'], ['opencode-go', 'opencode']]);
export function loginName(kind: string): string { return kind === 'opencode-go' ? 'OpenCode Go' : provider(loginService.get(kind) ?? '').name; }
/** The exact kind of key and the least access that reads usage. `also` says what else the key could do, where the provider has nothing narrower. */
export interface KeyNeed { /** Where the key is made, when the catalog does not say. */ page?: string; docs?: string;
  /** Follows the word Paste. */
  need: string;
  /** What the provider calls it, when not a key. */
  word?: 'token'; also?: string;
  /** Where the person finds the ID that goes with it. */
  idHint?: string;
  /** An optional second key: whose it is, and what it adds. */
  second?: SecondKey;
}
export interface SecondKey { slot: string; name: string; from: string; word: string; adds: string; url: string }
export const secondHint = (key: SecondKey) => `Only to read ${key.adds}. Make it for your whole team. It could also change the team; Subset only reads.`;
const TEAM_ID = 'It starts with team_. You find it in the team’s Settings, under General.';
const KEYS: Partial<Record<UsageProvider, KeyNeed>> = {
  'factory-droid': { need: 'an API key from your Factory account.', page: 'https://app.factory.ai/settings/api-keys' },
  amp: { word: 'token', need: 'an access token from your Amp settings.', page: 'https://ampcode.com/settings' },
  // Devin's documentation names no page for the key that its quota needs.
  devin: { need: 'an API key from your Devin settings.', docs: 'https://docs.devin.ai/api-reference/authentication' },
  // The link is the provider's documentation, not the page where the key is made.
  cursor: { need: 'an Admin API key of your Cursor team.' },
  depot: { word: 'token', need: 'an organization token. A project token can’t read usage.', also: 'Depot has no read-only token, so this one can also change projects. Subset only reads.' },
  boat: { need: 'an API key that allows only account.read.' },
  instabox: { need: 'a Restricted key with only the scope images:read.' },
  vercel: { word: 'token', need: 'an access token for your team, with All Projects.', also: 'Vercel has no read-only token, so this one can also change the team. Subset only reads.', idHint: TEAM_ID },
  railway: { word: 'token', need: 'a token made for your workspace. One with “No workspace” can’t read usage.', also: 'Railway has no read-only token, so this one can also change the workspace. Subset only reads.', idHint: 'In Railway, press Cmd + K and choose Copy Active Workspace ID.' },
  digitalocean: { word: 'token', need: 'a token with only the scope billing:read.' },
  openrouter: { need: 'a management key with Billing, Activity and Budgets on Read Only.' },
  'vercel-ai-gateway': { need: 'an AI Gateway key.', also: 'This key can also spend your gateway credit. Subset only reads.', idHint: TEAM_ID,
    second: { slot: 'team', name: 'Vercel access token', from: 'Vercel', word: 'token', adds: 'budgets', url: 'https://vercel.com/account/tokens' } },
  xai: { need: 'a management key with access to Billing only, at the lowest level that can read.', also: 'This key can also buy credit. Subset only reads.', idHint: 'You find it in the xAI console, in the team’s settings.' },
  gamma: { need: 'an API key. Gamma has only one kind.', also: 'This key can also make documents and use credits. Subset only reads.' },
  manus: { need: 'an API key. Manus has only one kind.', also: 'This key has full access to your account. Subset only reads.' },
};
export const keyNeed = (id: string): KeyNeed => KEYS[id as UsageProvider] ?? { need: 'a key that can read billing.' };
export const keyWord = (id: string) => keyNeed(id).word ?? 'key';
export const loginOptions = {
  current: 'The current Codex sign-in', browser: 'Another ChatGPT account, in the browser',
  'claude-default': 'The default Claude Code sign-in', folder: 'Another Claude Code folder',
};
export const budgetHelp = (id: string) => id === 'xai'
  ? 'The API stops once the prepaid credit is used up and the postpaid amount has reached the soft limit.' : '';
export const categoryName = (id: Category) => CATEGORIES.find((item) => item.id === id)!.name;

export type Unit = 'USD' | 'credits' | 'hours';
export interface Quota { label: string; /** The provider's own split of its limits, shown as tabs: Gemini and third-party, or standard and Core. */ group?: string; used: number; resetsInH: number | null; /** The quota's full length, for the pace estimate. */ hours?: number; /** Every recorded reading of the last eight days: when, and percent used. */ past?: Array<[number, number]>; }
export interface GraphDay {
  date: string; fromDate?: string; amount: number | null; today: boolean;
  timeZone: 'UTC' | 'America/Los_Angeles' | 'local';
  basis: 'reported' | 'calculated'; at?: string;
}
export interface MoneyHistory { past?: Array<number | null>; days?: GraphDay[] }
interface Figure extends Partial<Base> {
  label: string; worked?: boolean; parts?: Reading[];
}
export interface Credit extends Figure, MoneyHistory {
  amount: number; unit: 'USD' | 'credits'; price?: string; expiresInD?: number; expiresAt?: string | null; earliest?: boolean;
}
export interface Spend extends Figure, MoneyHistory {
  amount: number; from: string | null; to?: string; periodStart: string | null; periodEnd: string | null;
  fullDays?: number; estimate?: boolean;
}
export interface Cap extends Figure {
  limit?: number; used?: number; left?: number; stops: 'stops' | 'message' | 'unknown';
  period: string; resets?: string; covers: string;
}
export interface PlanAmount extends Figure {
  included?: number; left?: number; unit: Unit; renews?: string; endsOn?: string | null;
}
export interface Account {
  id: string; provider: UsageProvider; name: string; who?: string; plan?: string; state: AccountState;
  problem?: string; why?: string; /** The program that has to run once before there is anything to read. */ waitsFor?: string; nextReadAt?: string; readMinAgo: number | null;
  observedAt: string | null; staleAfterMs: number; stale: boolean;
  tag?: 'Default'; alsoIn?: string[]; collector?: ConnectedProfile['collector']; profile?: ConnectedProfile;
  credentials?: Record<string, string>; /** The keys this computer keeps for it, by slot: since when, never a key or a part of one. */ keys?: Record<string, StoredKey>;
  scope?: string; hidden?: boolean; pinned?: boolean;
  source: { method: Method; value: string }; banked?: number; bankedUntil?: string;
  bankedList?: Array<{ name: string; granted?: string; expires?: string }>;
  /** Display name and ID of the visible copy counted in totals. */
  sameAs?: string; sameAsId?: string;
  gaps?: Partial<Record<Measure, Gap>>; missing: MissingMeasure[]; measuresLeftOut: number;
  quota?: Quota[]; credits?: Credit[]; spend?: Spend; spends?: Spend[]; caps?: Cap[] | null; includes?: PlanAmount[];
  unknown?: string; unknownShort?: string;
  /** Normalized input for the shared spend arithmetic. */
  usage: UsageAccount;
}

export const clock = { now: Date.now() };
export const DAY = 86_400_000;
export const supports = (account: Account, measure: Measure) => provider(account.provider).supports.includes(measure);
const NOUN: Record<Measure, string> = { quota: 'quotas', credit: 'credit balances', spend: 'spend', cap: 'budgets', plan: 'a plan' };
/** What a provider has no way to report. Said once per provider, never as an error. */
export const unavailableText = (id: string, accounts: Account[] = []) => {
  if (provider(id).id === 'unknown') return '';
  const names = (['quota', 'credit', 'spend', 'cap', 'plan'] as Measure[]).filter((measure) => !provider(id).supports.includes(measure) && !(measure === 'plan' && accounts.some((account) => account.plan))).map((measure) => NOUN[measure]);
  return names.length ? `${provider(id).name} doesn’t report ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]}.` : '';
};
const GAP: Record<Gap, string> = {
  not_offered: 'Not offered by this provider', none_set: 'None set', plan_required: 'Needs another plan',
  needs_second_key: 'Needs a second key', needs_scope: 'Needs an ID', no_figure: 'No figure here',
  no_permission: 'Not allowed for this key', failed: 'Could not be read', other_currency: 'In another currency', unknown: 'Unknown',
};
export const basisText = (item: Pick<Figure, 'basis'>) => item.basis === 'calculated' ? 'Worked out by Subset' : 'Reported';
export const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const missingText = (item: MissingMeasure) => item.reason === 'no_figure' && item.note ? upper(item.note) : GAP[item.reason];
export function gap(account: Account, measure: Measure) {
  const reason = account.gaps?.[measure];
  if (!reason) return null;
  const entries = account.missing.filter((item) => measureKind(item.measure) === measure);
  const short = entries.length ? [...new Set(entries.map(missingText))].join(' · ') : GAP[reason];
  const long = reason === 'unknown' && account.unknown ? account.unknown
    : entries.find((item) => item.note)?.note ?? short;
  return { short, reason: GAP[reason], long };
}
export const absent = (account: Account, measure: Measure) => gap(account, measure)?.short ??
  (['signed-out', 'sign-in-refused', 'sign-in-ran-out', 'key-refused', 'down', 'key-missing', 'key-locked', 'key-unread', 'id-not-found'].includes(account.state) ? 'Not read' : 'Not reported');
export const nextTry = (account: Account, now = clock.now) => account.nextReadAt ? `Next try ${dayStamp(Date.parse(account.nextReadAt), now)}` : '';
const PROGRAMS: Record<string, string> = { 'claude-code': 'Claude Code', 'factory-droid': 'Droid', antigravity: 'Antigravity CLI' };
/** The program a person opens to renew its sign-in. */
export const programOf = (id: string) => PROGRAMS[id] ?? toolName(id);
export const nameOf = (account: Account) => account.name || account.who || provider(account.provider).name;
/** A percentage as the setting shows it: used, or left. */
export const shown = (used: number, percent: 'used' | 'left') => percent === 'used' ? Math.min(100, Math.max(0, used)) : Math.max(0, 100 - used);
export const tone = usedTone;
export const percentText = (value: number): string => {
  const whole = Math.round(value);
  return value < 100 && whole === 100 ? '>99%' : value > 0 && whole === 0 ? '<1%' : `${whole}%`;
};
export const usd = (value: number, round = false) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: round ? 0 : 2, maximumFractionDigits: round ? 0 : 2 });
export const amount = (value: number, unit: Unit) => unit === 'USD' ? usd(value) : `${value.toLocaleString('en-US')} ${unit}`;
/** A balance below zero is money owed. */
export const balance = (credit: Pick<Credit, 'amount' | 'unit'>) => credit.amount < 0 ? `${amount(-credit.amount, credit.unit)} owed` : amount(credit.amount, credit.unit);
export const ago = (minutes: number | null) => minutes === null ? 'Never read' : minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
/** The time of the last read as today's cards show it: the time alone on the same day. */
export const readAt = (account: Pick<Account, 'observedAt'>) => account.observedAt ? Date.parse(account.observedAt) : null;
const same = (time: number, now: number) => new Date(time).toDateString() === new Date(now).toDateString();
export const stamp = (time: number | null, now = clock.now) => time === null ? 'Never' : new Date(time).toLocaleString('en-US', same(time, now) ? { timeStyle: 'short' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** The time alone today, the word tomorrow for the next day, and the date after that. */
export const dayStamp = (time: number, now = clock.now) => same(time, new Date(now).setDate(new Date(now).getDate() + 1)) ? `tomorrow, ${new Date(time).toLocaleString('en-US', { timeStyle: 'short' })}` : stamp(time, now);
export const exact = (time: number) => new Date(time).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export const stale = (account: Account) => account.stale;
export const readTitle = (account: Account) => { const at = readAt(account); return at === null ? 'Not refreshed yet' : `Refreshed ${exact(at)} (${agoText(new Date(at).toISOString(), clock.now)}${stale(account) ? `, older than ${compactDuration(account.staleAfterMs)}` : ''})${account.nextReadAt ? `. ${nextTry(account)}` : ''}`; };
const FIRST = new Set(['Gemini', 'Standard']);
/** The tabs of an account whose limits come in groups, and what one tab shows. */
export const quotaGroups = (account: Account) => { const names = [...new Set((account.quota ?? []).map((window) => window.group ?? ''))]; return names.length > 1 ? names.sort((a, b) => Number(FIRST.has(b)) - Number(FIRST.has(a))) : []; };
export const quotasIn = (account: Account, group?: string) => { const groups = quotaGroups(account); const at = groups.includes(group ?? '') ? group : groups[0]; return groups.length ? account.quota!.filter((window) => (window.group ?? '') === at) : account.quota ?? []; };
/** A limit's name inside its tab, where the group is already said. */
export const shortLabel = (window: Quota) => { const text = window.group && window.label.toLowerCase().startsWith(`${window.group.toLowerCase()} `) ? window.label.slice(window.group.length + 1) : window.label; return text.charAt(0).toUpperCase() + text.slice(1); };
/** What a provider's cards can leave out: each limit by its name, and the other measures and the trend as one part each. */
export interface Part { id: string; name: string; limit?: boolean }
const PART: Record<Exclude<Measure, 'quota'>, string> = { credit: 'Credits', spend: 'Spend', cap: 'Budgets', plan: 'Included in the plan' };
export function partsOf(accounts: Account[]): Part[] {
  const labels = (list: string[]) => [...new Set(list)]; const one = (id: keyof typeof PART, found: boolean, names: string[]): Part[] => found ? [{ id, name: names.length === 1 ? names[0] : PART[id] }] : [];
  return [...labels(accounts.flatMap((account) => account.quota?.map((window) => window.label) ?? [])).map((label) => ({ id: `quota:${label}`, name: label, limit: true })), ...(accounts.some((account) => !unread(account)) ? [{ id: 'trend', name: 'Trend chart' }] : []),
    ...one('credit', accounts.some((account) => account.credits || account.gaps?.credit), labels(accounts.flatMap((account) => account.credits?.map((credit) => credit.label) ?? []))), ...one('spend', accounts.some((account) => account.spend || account.gaps?.spend), []),
    ...one('cap', accounts.some((account) => account.caps !== undefined || account.gaps?.cap), labels(accounts.flatMap((account) => account.caps?.map((cap) => cap.label) ?? []))), ...one('plan', accounts.some((account) => account.includes || account.gaps?.plan), labels(accounts.flatMap((account) => account.includes?.map((item) => item.label) ?? [])))];
}
/** The account without the parts its provider's cards leave out. An account that was read stays one that was read. */
export function without(account: Account, off: readonly string[]): Account {
  if (!off.length || unread(account)) return account; const has = (id: string) => off.includes(id); const gaps = Object.fromEntries(Object.entries(account.gaps ?? {}).filter(([measure]) => !has(measure))) as Account['gaps'];
  return { ...account, quota: (account.quota ?? []).filter((window) => !has(`quota:${window.label}`)), ...(account.gaps ? { gaps } : {}), ...(has('credit') ? { credits: undefined } : {}), missing: account.missing.filter((item) => !has(measureKind(item.measure))), ...(has('spend') ? { spend: undefined, spends: undefined, usage: { ...account.usage, measures: [] } } : {}), ...(has('cap') ? { caps: undefined } : {}), ...(has('plan') ? { includes: undefined } : {}) };
}
/** A page of the provider's own that is the same for every account. */
export const LINKS: Record<string, { text: string; href: string; tip: string }> = { 'claude-code': { text: 'Limit resets on claude.ai', href: 'https://claude.ai/settings/usage', tip: 'Opens claude.ai with your browser sign-in. A limit reset can only be used there' } };
/** The two pages the foot of the dashboard links to. */
export const SITES = { maker: 'https://21n.co', code: 'https://github.com/21nCo/subset' };
/** Only for the provider's own sign-in: a Claude login kept in another tool may not be the one the browser has. */
export const linkOf = (group: Group) => group.accounts.some((account) => account.usage.provider === group.provider.id && !['signed-out', 'sign-in-refused', 'sign-in-ran-out'].includes(account.state) && !unread(account)) ? LINKS[group.provider.id] : undefined;
export const inTime = (days: number) => days < 1 / 24 ? 'under 1h' : days < 1 ? `${Math.round(days * 24)}h` : days < 2 ? `1d ${Math.round((days - 1) * 24)}h` : `${Math.round(days)} days`;
/** Where a quota ends up if use goes on as it has since the quota started: an estimate, and only once enough of it has passed. */
export function paceOf(window: Quota, percent: 'used' | 'left'): { text: string; tone?: Tone } | null {
  if (!window.hours || window.resetsInH === null || window.used >= 100) return null;
  const pace = windowPace({ usedPercent: window.used, durationMinutes: window.hours * 60, resetsAt: new Date(clock.now + window.resetsInH * 3_600_000).toISOString() } as UsageWindow, clock.now); if (!pace) return null;
  if (pace.beforeReset) return { text: `Runs out in ${compactDuration(pace.exhaustsInMs)}`, tone: 'bad' };
  return { text: paceText(pace, percent === 'left' ? 'remaining' : 'used').line };
}
/** The words of `paceOf` when a quota runs out before it starts again, so that every page says the same about it. */
export const runsOut = (window: Quota): string | undefined => { const pace = paceOf(window, 'used'); return pace?.tone === 'bad' ? pace.text : undefined; };
export const bankedText = (account: Account) => account.banked ? `${account.banked} banked ${account.banked === 1 ? 'reset' : 'resets'}` : '';
export const endTone = (days: number): Tone => days <= 3 ? 'bad' : days <= 10 ? 'warn' : 'good';
export const dateIn = (days: number) => new Date(clock.now + days * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
export const STATE: Record<AccountState, { label: string; tone: Tone }> = {
  loading: { label: 'Reading', tone: 'muted' }, 'no-reading': { label: 'No reading', tone: 'muted' }, ok: { label: 'Up to date', tone: 'good' }, partly: { label: 'Partly read', tone: 'warn' }, older: { label: 'Older values', tone: 'warn' }, waiting: { label: 'Waiting', tone: 'warn' },
  blocked: { label: 'Blocked', tone: 'bad' }, 'key-missing': { label: 'Key missing', tone: 'bad' }, 'key-unread': { label: 'Key not readable', tone: 'warn' },
  'key-locked': { get label() { return `${upper(here.words.short.replace('the ', ''))} locked`; }, tone: 'warn' },'key-refused': { label: 'Key refused', tone: 'bad' }, 'id-not-found': { label: 'ID not found', tone: 'bad' }, 'not-allowed': { label: 'Key not allowed', tone: 'bad' }, 'other-plan': { label: 'Needs another plan', tone: 'muted' },
  down: { label: 'No answer', tone: 'warn' }, newer: { label: 'Needs a newer Subset', tone: 'warn' }, 'signed-out': { label: 'Signed out', tone: 'bad' }, 'sign-in-refused': { label: 'Sign-in refused', tone: 'bad' }, 'sign-in-ran-out': { label: 'Sign-in ran out', tone: 'warn' },
};
/** Nothing to show: no values were ever read, or the page cannot understand them. */
export const unread = (account: Account) => !account.quota && !account.credits && !account.spend && account.caps === undefined && !account.includes && !account.gaps;
export const aged = (account: Account) => ['older', 'waiting', 'down', 'signed-out', 'sign-in-refused', 'sign-in-ran-out', 'key-refused', 'key-locked', 'key-unread'].includes(account.state) && !unread(account);
/** Read with a key, kept here or in a variable. */
export const keyed = (account: Account) => account.source.method === 'key' || !!account.credentials;
export const sourceText = (account: Account) => !keyed(account) ? account.source.value : account.state === 'key-missing' ? 'No key' : `Key in ${account.source.value}`;
/** This computer holds a key of the account that can be replaced or removed. */
export const keepsKey = (item: Pick<ConnectedProfile, 'storedKeys'> | undefined) => Object.values(item?.storedKeys ?? {}).some((key) => !key.removed);
/** The day a key was saved. The year shows when it is not this one. */
export const sinceText = (day: string) => {
  const at = new Date(day); const year = at.getUTCFullYear() === new Date(clock.now).getUTCFullYear() ? {} : { year: 'numeric' as const };
  return at.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...year });
};
/** Only another key helps. */
export const needsKey = (account: Account) => ['key-missing', 'key-refused', 'not-allowed'].includes(account.state);
/** One line above the page speaks for all accounts behind a locked key store, so none of them needs a look of its own. */
export const needsLook = (account: Account) => !['ok', 'loading', 'key-locked'].includes(account.state);

/** Share of a budget used, only when the provider gives both numbers. */
export const share = (cap: Cap): number | null => cap.limit === undefined || cap.used === undefined ? null : cap.limit === 0 ? 100 : cap.used / cap.limit * 100;
export const budgetLimit = (value: number) => usd(value, Number.isInteger(value));
export const capValue = (cap: Cap, percent: 'used' | 'left' = 'used'): string => { const used = share(cap); if (cap.left !== undefined && cap.left <= 0) return 'Used up'; if (used !== null) return `${percentText(shown(used, percent))}`; return cap.left !== undefined ? `${usd(cap.left)} left` : cap.limit !== undefined ? budgetLimit(cap.limit) : cap.used !== undefined ? `${usd(cap.used)} used` : 'Unknown'; };
export function capSub(cap: Cap): string {
  const details: string[] = [];
  if (cap.used !== undefined && cap.limit !== undefined) {
    details.push(`${usd(cap.used)} of ${budgetLimit(cap.limit)} used`);
  } else {
    if (cap.left !== undefined && cap.limit !== undefined) details.push(`${budgetLimit(cap.limit)} limit`);
    if (cap.left !== undefined && cap.used !== undefined) details.push(`${usd(cap.used)} used`);
    details.push(cap.limit === undefined ? 'Limit not reported' : 'Used amount not reported');
  }
  if (cap.left !== undefined && (cap.left <= 0 || share(cap) !== null)) details.push(`${usd(cap.left)} left`);
  return details.join(' · ');
}
export const capText = (cap: Cap): string => `${{ stops: 'Stops usage', message: 'Sends a message', unknown: 'Effect not reported' }[cap.stops]}${cap.resets ? `, resets ${cap.resets.replace(' ', '\u00a0')}` : `, ${cap.period.toLowerCase()}`}`;
/** The same with what the budget covers and what its end means, where there is room to say it. */
export const capFull = (cap: Cap, id: string): string => [cap.covers !== cap.label && cap.covers !== 'Account' ? cap.covers : '', capText(cap), budgetHelp(id).replace(/\.$/, '')].filter(Boolean).join('. ');
/** The last day of a contract. The year shows once the day alone could be taken for another. */
export const endDay = (day: string) => new Date(day).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(Date.parse(day) - clock.now > 330 * DAY ? { year: 'numeric' } : {}) });
/** The budget that matters most: used up, then the fullest, then one with only an amount left. */
export const mainCap = (account: Account): Cap | null => account.caps?.length ? [...account.caps].sort((a, b) => (share(b) ?? (b.left !== undefined && b.left <= 0 ? 100 : 0)) - (share(a) ?? (a.left !== undefined && a.left <= 0 ? 100 : 0)))[0] : null;
export const creditEnd = (credit: Credit) => credit.expiresInD === undefined ? '' : `${credit.earliest ? 'First part expires' : 'Expires'} ${dateIn(credit.expiresInD)}`;
export const mainCredit = (account: Account): Credit | null => account.credits?.length ? account.credits.find((credit) => credit.amount < 0) ?? account.credits[0] : null;
export const spendText = (spend: Spend, full = false) => [
  spend.from && spend.to ? `${spend.from} to ${spend.to}` : spend.from ? `From ${spend.from}` : spend.to ? `Until ${spend.to}` : 'No period given',
  spend.note, full && spend.worked && 'worked out by Subset',
].filter(Boolean).join(', ');
/** Dollar balances together, or null when any is unknown, owed or in another unit. */
export const dollars = (account: Account): number | null => account.credits?.length && account.credits.every((credit) => credit.unit === 'USD' && credit.amount >= 0) ? account.credits.reduce((total, credit) => total + credit.amount, 0) : null;
/** Average spend of a completed day, only where all of it comes out of the balance. */
export const daily = (account: Account): number | null => {
  const { spend } = account;
  if (!provider(account.provider).estimates || account.gaps?.spend || outdated(account) || account.spends?.length !== 1) return null;
  if (spend?.asOf && account.observedAt && Date.parse(spend.asOf) < Date.parse(account.observedAt)) return null;
  return spend?.fullDays && spend.amount > 0 ? spend.amount / spend.fullDays : null;
};
/** Days a balance lasts at that average. An estimate from one read, never a trend. */
export const lasts = (account: Account): number | null => { const left = dollars(account); const pace = daily(account); return left && pace ? left / pace : null; };
export const about = (days: number) => days < 1 ? 'Under a day' : `About ${Math.round(days)} ${Math.round(days) === 1 ? 'day' : 'days'}`;
/** Why a provider that can have an estimate has none on this account. */
export const noEstimate = (account: Account): string => !provider(account.provider).estimates || !account.credits || lasts(account) !== null ? '' : account.gaps?.spend === 'no_permission' ? 'No days-left estimate: this key can’t see spend' : (account.gaps?.spend === 'no_figure' || account.spend && !account.spend.fullDays) ? 'Days-left estimate starts after one full day of spend' : '';

export type EventKind = 'owed' | 'credit' | 'expiry' | 'quota';
export interface UsageEvent { key: string; account: Account; kind: EventKind; credit?: Credit; days: number; text: string; detail: string; tone: Tone; estimate: boolean; }
/** Balances that end within `horizon` days, soonest first (owed first), and nearly used quotas. */
export function eventsFor(accounts: Account[], horizon = 30): UsageEvent[] {
  const events: UsageEvent[] = [];
  for (const account of accounts) {
    if (account.hidden || account.sameAsId || outdated(account)) continue;
    for (const credit of account.credits ?? []) {
      if (credit.amount < 0) events.push({ key: `${account.id}:${credit.id ?? credit.label}:owed`, account, credit, kind: 'owed', days: 0, text: 'Below zero', detail: balance(credit), tone: 'bad', estimate: false });
      else if (credit.expiresInD !== undefined && credit.amount > 0) events.push({ key: `${account.id}:${credit.id ?? credit.label}:expiry`, account, credit, kind: 'expiry', days: credit.expiresInD, text: creditEnd(credit), detail: `${balance(credit)} ${credit.label.toLowerCase()}`, tone: endTone(credit.expiresInD), estimate: false });
    }
    const days = lasts(account); if (days !== null) events.push({ key: `${account.id}:credit`, account, kind: 'credit', days, text: about(days), detail: `Estimate: ${usd(dollars(account)!)} at ${usd(daily(account)!)} a day`, tone: endTone(days), estimate: true });
    for (const window of account.quota ?? []) if (window.used >= 85) events.push({ key: `${account.id}:${window.label}`, account, kind: 'quota', days: (window.resetsInH ?? 0) / 24, text: `${window.label} quota`, detail: `${percentText(window.used)} used`, tone: tone(window.used), estimate: false });
  }
  return events.filter((event) => event.days <= horizon).sort((a, b) => Number(b.kind === 'owed') - Number(a.kind === 'owed') || a.days - b.days);
}
/** Balances that end after the ranking's horizon, by date or by estimate. */
export const endsLater = (accounts: Account[], horizon: number) => eventsFor(accounts, Infinity).filter((event) => event.kind !== 'quota' && event.days > horizon);
/** Balances with no known end. Listed apart, so the ranking does not look complete. */
export const undated = (accounts: Account[]) => accounts.flatMap((account) => {
  if (account.hidden || account.sameAsId || outdated(account) || lasts(account) !== null) return [];
  const credits = account.credits?.filter((credit) => credit.amount > 0 && credit.expiresInD === undefined);
  return credits?.length ? [{ ...account, credits }] : [];
});

/** The state in a few words, with the program an account still waits for. */
export const stateText = (account: Account) => account.waitsFor ? `Waiting for ${account.waitsFor}` : STATE[account.state].label;
/** All of it, for a tooltip: what is wrong, how old the values are, and the next try. */
export const problemText = (account: Account) => ['ok', 'loading'].includes(account.state) ? '' : [`${stateText(account)}.`, account.problem?.replaceAll('`', ''), aged(account) ? `Values from ${ago(account.readMinAgo)}.` : '', account.nextReadAt ? `${nextTry(account)}.` : ''].filter(Boolean).join(' ');
/** Values from before a sign-in or key stopped working: shown with their time, never counted as current. */
export const outdated = (account: Account) => ['signed-out', 'sign-in-refused', 'sign-in-ran-out', 'key-refused'].includes(account.state);
const ORDER: AccountState[] = ['blocked', 'signed-out', 'sign-in-refused', 'sign-in-ran-out', 'key-missing', 'key-refused', 'not-allowed', 'id-not-found', 'key-unread', 'key-locked', 'down', 'waiting', 'older', 'partly', 'newer', 'other-plan'];
/** Worst first: stopped, then unreadable, then late, then partial. */
export const bySeverity = (a: Account, b: Account) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state);
export const hiddenText = (count: number) => count ? `${count} hidden account${count === 1 ? '' : 's'} not counted` : '';
export const omittedText = (count: number) => count ? `${count} account${count === 1 ? ' is' : 's are'} not shown` : '';
export const measuresLeftText = (account: Account) => account.measuresLeftOut ? `${account.measuresLeftOut} measure${account.measuresLeftOut === 1 ? '' : 's'} left out` : '';
// Live accounts already resolve duplicate identities. A filter can remove that representative.
export function representatives(accounts: Account[]): Account[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  for (const account of accounts) {
    const id = account.sameAsId;
    if (!id) continue;
    const first = byId.get(id);
    if (!first || (first.id !== id && outdated(first) && !outdated(account))) byId.set(id, account);
  }
  return accounts.map((account) => account.sameAsId && byId.get(account.sameAsId) === account
    ? { ...account, sameAsId: undefined, usage: { ...account.usage, sameAs: undefined } }
    : account);
}
export interface Totals { leftOut: ReturnType<typeof sumSpend>['leftOut']; spend: number; readers: number; left: string; categories: Array<{ id: Category; name: string; spend: number; accounts: number }>; caps: Array<{ account: Account; cap: Cap; used: number | null }>; attention: Account[]; }
/** Dollar spend of accounts that give a period, each in its own period. The same account twice counts once. */
export function totals(accounts: Account[]): Totals {
  // Values from before a key stopped working are never part of a current total.
  const old = (item: Account) => outdated(item) && !item.hidden && !item.sameAsId && !!item.spends;
  const late = accounts.filter(old);
  const sum = (list: Account[]) => sumSpend(list.map((item) => item.usage));
  const { total, leftOut } = sum(accounts.filter((item) => !old(item)));
  const omitted = new Map(leftOut.map((item) => [item.accountId, item.reason]));
  const visible = accounts.filter((item) => !item.hidden);
  const count = (reason: Totals['leftOut'][number]['reason']) => leftOut.filter((item) => item.reason === reason).length;
  const other = visible.filter((item) => omitted.get(item.id) === 'no_spend' && item.gaps?.spend === 'other_currency').length;
  const unreadSpend = visible.filter((item) => omitted.get(item.id) === 'no_spend' && supports(item, 'spend') && item.gaps?.spend !== 'other_currency').length;
  return { spend: total, leftOut, readers: accounts.length - late.length - leftOut.length,
    left: ['subscription fees', unreadSpend ? `${unreadSpend} ${unreadSpend === 1 ? 'account' : 'accounts'} whose spend wasn’t read` : '',
      late.length ? `${late.length} ${late.every((item) => item.state === 'key-refused') ? 'whose key was refused' : late.every((item) => item.state === 'sign-in-refused') ? 'whose sign-in was refused' : late.every((item) => item.state === 'sign-in-ran-out') ? 'whose sign-in ran out' : 'signed out'}` : '',
      other ? `${other} in another currency` : '', count('unknown_period') ? `${count('unknown_period')} without a period` : '',
      count('partOf') ? `${count('partOf')} already included` : '', count('sameAs') ? `${count('sameAs')} connected twice` : ''].filter(Boolean).join(', '),
    categories: CATEGORIES.map((category) => {
      const inside = visible.filter((account) => provider(account.provider).category === category.id);
      return { id: category.id, name: category.name, accounts: inside.length, spend: sum(inside.filter((item) => !old(item))).total };
    }),
    caps: visible.filter((account) => !account.sameAsId).flatMap((account) => (account.caps ?? []).map((cap) => ({ account, cap, used: cap.left !== undefined && cap.left <= 0 ? 100 : share(cap) }))).filter((item) => item.used !== null && item.used >= 60).sort((a, b) => b.used! - a.used!),
    attention: visible.filter(needsLook).sort(bySeverity) };
}
export interface Group { provider: Provider; accounts: Account[]; }
export const groupByProvider = (accounts: Account[]): Group[] => [...PROVIDERS, unknown].map((item) => ({ provider: item, accounts: accounts.filter((account) => !account.hidden && account.provider === item.id) })).filter((group) => group.accounts.length);
/** Puts cards of one or more columns into rows of `cols`, widest first, so holes fall at the end. The reading order is the order on screen. */
export function pack<T>(items: T[], cols: number, span: (item: T) => number): T[] {
  const left = [...items].sort((a, b) => span(b) - span(a)); const out: T[] = []; let room = cols;
  while (left.length) { const at = left.findIndex((item) => span(item) <= room); if (at < 0) { room = cols; continue; } const [item] = left.splice(at, 1); out.push(item); room -= span(item); if (room <= 0) room = cols; }
  return out;
}
export interface Headline { label: string; value: string; note?: string; tone?: Tone; none?: boolean; }
/** A provider's headline figures across its accounts: what is most useful to know before reading them one by one. Every provider has at least three; one it cannot give says so. */
export function headlines(group: Group, percent: 'used' | 'left' = 'used'): Headline[] {
  const say = (used: number) => `${percentText(shown(used, percent))} ${percent}`;
  const { provider: item, accounts } = group; const live = accounts.filter((account) => !account.hidden && !account.sameAsId && !outdated(account)); const out: Headline[] = []; const one = accounts.length === 1; const lower = (text: string) => text.replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase());
  const of = (count: number) => count < accounts.length ? `${count} of ${accounts.length} accounts` : `${count} accounts`; const coding = item.category === 'coding' || !item.supports.includes('credit') && !item.supports.includes('spend');
  const full = live.filter((account) => account.quota?.length).map((account) => ({ account, window: account.quota!.reduce((a, b) => b.used > a.used ? b : a) })).sort((a, b) => a.window.used - b.window.used);
  if (coding && full.length) { const [best, worst] = [full[0], full.at(-1)!]; const hot = worst.window.used >= 85 ? tone(worst.window.used) : undefined;
    if (full.length > 1) out.push({ label: 'Most room', value: nameOf(best.account), note: `${best.window.label} quota ${say(best.window.used)}` }, { label: 'Closest to its limit', value: say(worst.window.used), note: `${nameOf(worst.account)}, ${lower(worst.window.label)} quota`, tone: hot });
    else { const next = Math.min(...worst.account.quota!.map((window) => window.resetsInH ?? Infinity)); out.push({ label: 'Fullest quota', value: say(worst.window.used), note: `${worst.window.label} quota`, tone: hot }); if (next < Infinity) out.push({ label: 'Next reset', value: `In ${inTime(next / 24)}`, note: `${worst.account.quota!.find((window) => window.resetsInH === next)!.label} quota` }); } }
  if (item.id === 'unknown') return [];
  const spent = live.filter((account) => account.spend && uncounted(account) === null); if (spent.length) out.push({ label: 'Spend this period', value: usd(totals(spent).spend), note: one ? spendText(spent[0].spend!) : of(spent.length) });
  const credit = live.map((account) => ({ account, credit: mainCredit(account) })).filter((entry) => entry.credit); const owed = credit.filter((entry) => entry.credit!.amount < 0);
  if (owed.length) out.push({ label: 'Credits left', value: balance(owed[0].credit!), note: one ? owed[0].credit!.label : `${nameOf(owed[0].account)}, ${lower(owed[0].credit!.label)}`, tone: 'bad' });
  else if (credit.length && credit.every((entry) => dollars(entry.account) !== null) && credit.some((entry) => entry.account.credits!.length > 1)) out.push({ label: 'Credits left', value: usd(credit.reduce((sum, entry) => sum + dollars(entry.account)!, 0)), note: one ? `${credit[0].account.credits!.length} balances` : of(credit.length) });
  else if (credit.length && credit.every((entry) => entry.credit!.unit === credit[0].credit!.unit)) out.push({ label: 'Credits left', value: amount(credit.reduce((sum, entry) => sum + entry.credit!.amount, 0), credit[0].credit!.unit), note: one || credit.length === accounts.length && credit.every((entry) => entry.credit!.label === credit[0].credit!.label && entry.credit!.label !== 'Credits') ? `${credit[0].credit!.label}${one ? '' : `, ${of(credit.length)}`}` : of(credit.length) });
  const ends = eventsFor(accounts, Infinity).find((event) => event.kind === 'expiry' || event.kind === 'credit'); if (ends) out.push({ label: 'Ends first', value: ends.kind === 'credit' ? ends.text : dateIn(ends.days), note: `${one ? '' : `${nameOf(ends.account)}, `}${ends.kind === 'credit' ? 'an estimate' : ends.detail}`, tone: ends.days <= 10 ? endTone(ends.days) : undefined });
  const cap = limits(live).find((row) => row.kind === 'cap'); if (cap && !coding) out.push({ label: 'Fullest budget', value: say(cap.used), note: one ? cap.label : `${nameOf(cap.account)}, ${lower(cap.label)}`, tone: cap.used >= 85 ? tone(cap.used) : undefined });
  if (out.length < 3) { const LABEL: Array<[Measure, string]> = [['quota', 'Quota'], ['credit', 'Credits left'], ['spend', 'Spend this period'], ['cap', 'Budget']]; const have = new Set(out.map((entry) => entry.label));
    if (credit.length && credit.every(({ account }) => account.credits?.every((entry) => !entry.expiresAt)) && !ends && !owed.length) out.push({ label: 'Ends first', value: 'No end date', note: `${item.name} reports none`, none: true });
    // What it can report but has not comes before what it never reports.
    for (const [measure, label] of LABEL.filter(([measure, label]) => !have.has(label) && !(measure === 'quota' && (!coding || full.length)) && !(measure === 'cap' && have.has('Fullest budget'))).sort(([a], [b]) => Number(item.supports.includes(b)) - Number(item.supports.includes(a)))) {
      if (out.length >= 3) break; const why = accounts.map((account) => gap(account, measure)).find(Boolean); const can = item.supports.includes(measure);
      out.push({ label, value: !can ? 'Not available from this provider' : why?.short ?? (accounts.every((account) => account.state === 'loading') ? 'Reading…' : accounts.every((account) => account.caps === null) && measure === 'cap' ? 'None set' : 'Not read'), note: can && why ? accounts.find((account) => account.unknownShort)?.unknownShort ?? why.reason : undefined, none: true });
    } }
  return out.slice(0, 4);
}
/** Lower comes first: stopped or unreadable accounts and used-up quotas, then whatever ends soonest. 99 means nothing is pressing. */
export function urgency(account: Account, next?: UsageEvent): number {
  const full = Math.max(0, ...(account.quota ?? []).map((window) => window.used)); const cap = mainCap(account); const used = cap ? cap.left !== undefined && cap.left <= 0 ? 100 : share(cap) ?? 0 : 0;
  return Math.min(STATE[account.state].tone === 'bad' ? ORDER.indexOf(account.state) / 100 : 99, full >= 100 ? .2 : full >= 85 ? 1 : 99, cap?.stops === 'message' ? used >= 85 ? 20 : 99 : used >= 100 ? .3 : used >= 85 ? 2 : 99, next?.days ?? 99, ['partly', 'older', 'waiting', 'down', 'newer', 'key-locked', 'key-unread'].includes(account.state) ? 14 : 99);
}

/** One budget or quota as a share of its limit, for lists that rank both together. */
export interface Limit { key: string; account: Account; kind: 'cap' | 'quota'; label: string; used: number; /** Percent used or left, as the setting says. */ shown: number; amount: string; of: string; note: string; /** It runs out before it starts again, though it can be far from full now. */ early?: string; }
/** Every budget and quota with a known share, fullest first. A quota's `amount` follows the used or left setting. */
export function limits(accounts: Account[], percent: 'used' | 'left' = 'used'): Limit[] {
  return accounts.filter((account) => !account.hidden && !account.sameAsId && !outdated(account)).flatMap((account): Limit[] => [
    ...(account.caps ?? []).flatMap((cap): Limit[] => { const used = cap.left !== undefined && cap.left <= 0 ? 100 : share(cap); return used === null ? [] : [{ key: `${account.id}:budget:${cap.id ?? cap.label}`, account, kind: 'cap', label: cap.label, used, shown: shown(used, percent), amount: cap.used === undefined ? capValue(cap, percent) : percent === 'used' ? usd(cap.used) : `${percentText(shown(used, percent))}`, of: cap.limit !== undefined ? percent === 'used' ? `of ${budgetLimit(cap.limit)}` : `left of ${budgetLimit(cap.limit)}` : '', note: capText(cap) }]; }),
    ...(account.quota ?? []).map((window): Limit => ({ key: `${account.id}:${window.label}`, account, kind: 'quota', label: `${window.label} quota`, used: window.used, shown: shown(window.used, percent), amount: `${percentText(shown(window.used, percent))}`, of: percent, note: window.resetsInH === null ? 'Reset time not reported' : `Resets in ${inTime(window.resetsInH / 24)}`, early: runsOut(window) })),
  ]).sort((a, b) => b.used - a.used);
}
/** Why an account's spend is outside the total, or null when it is counted or the provider has none to give. */
export function uncounted(account: Account): string | null {
  if (outdated(account) && account.spend && !account.sameAsId) return `${usd(account.spend.amount)} from before the ${account.state === 'key-refused' ? 'key stopped working' : account.state === 'sign-in-refused' ? 'sign-in was refused' : account.state === 'sign-in-ran-out' ? 'sign-in ran out' : 'sign-in ended'}`;
  const reason = sumSpend([account.usage]).leftOut[0]?.reason;
  if (!reason || reason === 'hidden') return null;
  if (reason === 'sameAs') return `Same account as ${account.sameAs}, counted there`;
  if (reason === 'unknown_period') return 'No period given';
  if (reason === 'partOf') return 'Already included in another figure';
  if (!supports(account, 'spend')) return null;
  return gap(account, 'spend')?.long ?? (account.state === 'ok' ? 'Not reported' : STATE[account.state].label);
}

export const statusLineJson = (command: string) => JSON.stringify({ statusLine: { type: 'command', command } }, null, 2);
export const wrapperScript = (command: string) => `#!/bin/sh
# Sends the same status-line JSON to Subset and to your existing status line.
input=$(cat)
printf '%s' "$input" | ${command} >/dev/null 2>&1
printf '%s' "$input" | /path/to/your/existing-statusline`;

export function removalDetail(profile: ConnectedProfile) {
  if (profile.provider === 'codex-chatgpt') return profile.managed
    ? 'Its Subset-managed ChatGPT sign-in will be deleted from this computer.' : 'Its existing ChatGPT sign-in stays on this computer.';
  if (profile.storedKeys) return `${provider(profile.provider).name} isn’t changed.`;
  if (profile.credentials || profile.apiKeyConfigured || provider(profile.provider).signIn === 'env-key') return 'The environment credential is not changed.';
  if (!profile.collector && !profile.collectCommand) return 'The upstream sign-in is not changed.';
  return `Its collected snapshot is deleted and an installed collector is removed from the CLI settings, restoring the previous status line. The upstream sign-in is not changed.${profile.defaultClaude ? ' The default Claude Code account will no longer be added automatically.' : ''}`;
}

export function collectorHint(account: Account, accounts: Account[] = [], now = clock.now) {
  const collector = account.collector;
  if (!collector) return '';
  const cli = account.provider === 'claude-code' ? 'Claude Code' : 'Antigravity CLI';
  const run = collector.lastRun;
  switch (collector.state) {
    case 'replaced': return `Another tool replaced this account's collector in ${cli} settings.`;
    case 'not-installed': return `Install the collector so ${cli} can report this account's quota.`;
    case 'other-account': {
      const other = accounts.find((item) => !item.hidden && item.id === collector.otherAccount);
      return `${cli} has one status line, and ${other?.name || 'another account'} collects through it. Only one ${cli} account can collect at a time.`;
    }
    case 'missing-directory': return `${cli} settings were not found for this account. Start the CLI once with this account.`;
    case 'unreadable': return 'The settings file is not valid JSON. Fix it, or set up the collector manually.';
    case 'manual': return "Set up the collector to read this account's quota.";
    case 'installed':
      if (!run) return `Collector installed${collector.installedAt ? ' ' + agoText(collector.installedAt, now) : ''} but hasn't run yet. Restart ${cli} sessions opened before that, then send a message.`;
      if (run.result === 'wrong-directory') return `The collector ran ${agoText(run.at, now)} from a different config directory and was ignored.`;
      if (run.result === 'no-quota') return `The collector ran ${agoText(run.at, now)}, but ${cli} sent no subscription quota${account.provider === 'claude-code' ? '. Claude Code sends it for Pro and Max plans after a response' : ''}.`;
      return `Last captured quota ${agoText(run.at, now)}.`;
  }
}
