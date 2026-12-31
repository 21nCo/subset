import { credentialEnvAllowed, readUsageStatus, type UsageAccount, type UsageProvider, type UsageStatus } from '../index.js';
import { isUsageHistory, type UsageHistory } from '../history.js';
import { isMeasureHistory, type MeasureHistory } from '../measure-history.js';
import { catalog } from '../providers/catalog.js';

export interface ConnectedProfile {
  id: string; label: string; provider: UsageProvider; managed: boolean; current: boolean;
  login?: string; entryId?: string; pinned?: true; hidden?: true;
  /** `credentials` names variables. `storedKeys` says of the other keys that this computer keeps them, never what they are. */
  credentials?: Record<string, string>; storedKeys?: Record<string, StoredKey>; scope?: string; collectCommand?: string;
  claudeConfigDir?: string; defaultClaude?: boolean; claudeSettingsFile?: string; claudeLaunchCommand?: string;
  factoryHome?: string; apiKeyConfigured?: boolean; factoryLaunchCommand?: string;
  collector?: {
    state: 'installed' | 'not-installed' | 'replaced' | 'other-account' | 'missing-directory' | 'unreadable' | 'manual';
    settingsFile: string | null; chained: boolean; existing?: boolean; otherAccount?: string;
    lastRun?: { at: string; result: 'saved' | 'no-quota' | 'wrong-directory' } | null; installedAt?: string | null;
  };
}
export interface StoredKey { since?: string; removed?: true; /** The variable it was copied from, while that is set. */ variable?: { name: string; same: boolean } }
export interface KeyStore { ok: boolean; reason?: 'unavailable' | 'locked'; platform: 'mac' | 'windows' | 'linux' }
export interface Access { /** Null when the browser does not say its own name. */ browser: string | null; command?: string; platform: KeyStore['platform']; /** Missing in a program from before 0.5.0. */ version?: string }
export type BrowserState = 'waiting' | 'queued' | 'no' | 'late' | 'unavailable' | 'paused' | 'full' | 'yes';
export interface BrowserRequest { id: string; number: string; secret: string; state: BrowserState }
export interface BrowserAnswer { state: BrowserState; retryAt?: string }
export interface AllowedBrowser { id: string; name: string | null; addedAt: string; lastUsedAt: string; current: boolean }
export interface AllowedBrowsers { browsers: AllowedBrowser[]; /** Sign-ins go on after Usage stops. */ lasting: boolean; /** A newer Devroll would make them last. */ update: boolean }
export interface LoginStart { supported: boolean; on: boolean; reason?: 'npx' | 'platform' | 'moved'; /** The question was never answered. */ offer: boolean }
export interface Connection {
  id: string; authUrl?: string | null; state: 'starting' | 'pending' | 'validating' | 'connected' | 'cancelled' | 'error';
  error?: string | null;
}
export interface Preferences { localCredentials: boolean; localCredentialsChosen: boolean }
export type StoredLogins = Record<string, Array<{ kind: string; entryId?: string; email?: string }>>;
export type Variables = Record<string, Record<string, string[]>>;
export type Changes = { label?: string; hidden?: boolean; pinned?: boolean };
export interface Addition {
  provider: Exclude<UsageProvider, 'unknown'>; label?: string; credentials?: Record<string, string>; /** Pasted keys by slot. */ keys?: Record<string, string>; scope?: string;
  claudeConfigDir?: string; factoryHome?: string; login?: string; entryId?: string;
}
export interface CheckResult { state: UsageAccount['state']; errors: UsageAccount['errors']; gives: string[] }
export interface Snapshot { status: UsageStatus; leftOut: number; history?: UsageHistory; measures?: MeasureHistory }
export interface LocalActions {
  startSession(): Promise<boolean>;
  profiles(): Promise<ConnectedProfile[]>;
  preferences(): Promise<Preferences>;
  setPreferences(localCredentials: boolean): Promise<Preferences>;
  variables(): Promise<Variables>;
  storedLogins(): Promise<StoredLogins>;
  check(body: Addition): Promise<CheckResult>;
  add(body: Addition): Promise<{ id: string }>;
  quickAdd(which: 'current' | 'claude-default'): Promise<{ id: string }>;
  patch(id: string, change: Changes): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  keyStore(): Promise<KeyStore>;
  /** The teams a pasted token can read, or null when it may not list them. */
  teams(body: Pick<Addition, 'provider' | 'keys' | 'credentials'>): Promise<Array<{ id: string; name: string }> | null>;
  /** Asks the provider first. The old key stays until the new one is accepted and saved. `scope` is the ID a new key needs, for an account without one. */
  setKeys(id: string, keys: Record<string, string> | 'variables', unchecked?: boolean, scope?: string): Promise<{ saved: boolean; check: CheckResult | null }>;
  removeKeys(id: string): Promise<unknown>;
  /** The next five work without a session. */
  access(): Promise<Access>;
  askBrowser(): Promise<BrowserRequest | BrowserAnswer>;
  /** With 'yes' this page has its session. */
  browserAnswer(request: BrowserRequest): Promise<BrowserAnswer>;
  showAgain(request: BrowserRequest): Promise<BrowserAnswer>;
  stopAsking(request: BrowserRequest): Promise<unknown>;
  browsers(): Promise<AllowedBrowsers>;
  dropBrowsers(which: string | 'others'): Promise<string[]>;
  restoreBrowsers(ids: string[]): Promise<string[]>;
  loginStart(): Promise<LoginStart>;
  setLoginStart(on: boolean): Promise<LoginStart>;
  endLoginOffer(): Promise<LoginStart>;
  collector(id: string, install: boolean): Promise<unknown>;
  reset(id: string, idempotencyKey: string): Promise<{ outcome: string }>;
  clearHistory(): Promise<unknown>;
  startLogin(label: string): Promise<Connection>;
  activeLogin(): Promise<Connection | null>;
  login(id: string): Promise<Connection>;
  cancelLogin(id: string): Promise<Connection>;
}

/** A host can push snapshots with store.receive, or supply them when asked to refresh. */
export interface UsageClient {
  /** `quiet`: nobody asked for this read, so the system must not be made to ask for a key again. */
  status(options?: { quiet?: boolean }): Promise<Snapshot | void>;
  history?(): Promise<UsageHistory>;
  measureHistory?(): Promise<MeasureHistory>;
  local?: LocalActions;
}
export class DashboardError extends Error {
  /** `no_session`, `stopped` when nothing answers, or a code of the server such as `key_store_locked`. */
  constructor(message: string, readonly code?: string) { super(message); }
}
/** The server names the command it was started with. Anything that is not such a name is left out. */
const sessionMessage = (command: unknown) => `This page has no dashboard session. ${typeof command === 'string'
  && /^subset[ -][a-z0-9-]{1,40}$/.test(command) ? `Run "${command}" again to open the dashboard in your default browser.` : 'Start Usage again to reopen the dashboard.'}`;
export const sessionKeyName = 'subset-usage.session';
const pathId = (id: string) => {
  if (!/^[\w-]{1,64}$/.test(id)) throw new DashboardError('Invalid account ID.');
  return id;
};

/** A key as it is pasted, without the spaces and line ends around it. */
export const validKey = (key: unknown) => typeof key === 'string' && /^[\x21-\x7e]{1,2048}$/.test(key.trim());
export function validAddition(body: Addition) {
  if (!Object.hasOwn(catalog, body.provider)) return false;
  const { credentials, scopeField } = catalog[body.provider];
  const fields = body.credentials ?? {};
  const keys = body.keys ?? {};
  return credentials.every(({ required, slot }) => !required || Object.hasOwn(fields, slot) || Object.hasOwn(keys, slot))
    && Object.entries(keys).every(([slot, key]) => !Object.hasOwn(fields, slot) && credentials.some((field) => field.slot === slot) && validKey(key))
    && Object.entries(fields).every(([slot, name]) => credentialEnvAllowed(body.provider, name, slot))
    && (body.scope === undefined ? !scopeField?.required : !!scopeField && !/[/\\?#\p{Cc}]/u.test(body.scope)
      && new RegExp(scopeField.pattern).test(body.scope));
}

export function httpClient(send: typeof fetch = fetch): Required<UsageClient> {
  let unstored = '';
  const key = () => {
    try { return localStorage.getItem(sessionKeyName) ?? unstored; } catch { return unstored; }
  };
  async function api<T>(path: string, method = 'GET', body?: object, more?: Record<string, string>, allow: number[] = []): Promise<T> {
    const response = await send('/api/' + path, {
      method, cache: 'no-store', redirect: 'error',
      headers: { 'X-Subset-Request': '1', 'X-Subset-Session': key(), ...(body ? { 'Content-Type': 'application/json' } : {}), ...more },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => { throw new DashboardError('Subset Usage isn’t running. Start it again in the terminal, then try again.', 'stopped'); });
    if (response.status === 401) throw new DashboardError(sessionMessage((await response.json().catch(() => null))?.command), 'no_session');
    const data = await response.json().catch(() => null);
    // The local service returns its own allowlisted messages. Never forward fetch exceptions.
    if (data && allow.includes(response.status)) return data;
    if (!response.ok || !data) throw new DashboardError(typeof data?.error === 'string' ? data.error : 'Account service is unavailable.', typeof data?.code === 'string' ? data.code : undefined);
    return data;
  }
  const submit = <T>(path: string, body: Addition) => validAddition(body)
    ? api<T>(path, 'POST', body) : Promise.reject(new DashboardError('Check the variable name and ID.'));
  const profile = (id: string) => 'profiles/' + pathId(id);
  const keep = (session: unknown) => {
    if (typeof session !== 'string' || !session) return;
    unstored = session;
    try { localStorage.setItem(sessionKeyName, session); } catch { /* It then lasts as long as this page. */ }
  };
  const asked = (request: BrowserRequest, method: string, end = '') =>
    api<BrowserAnswer & { session?: string }>('browser-request/' + pathId(request.id) + end, method, undefined, { 'X-Subset-Browser-Request': request.secret }, [409, 429]);
  return {
    async status({ quiet } = {}) {
      const read = readUsageStatus(await api(quiet ? 'status?quiet=1' : 'status'));
      if (!read) throw new DashboardError('Status response is invalid.');
      return read;
    },
    async history() {
      const value = await api('history');
      if (!isUsageHistory(value)) throw new DashboardError('Invalid quota history.');
      return value;
    },
    async measureHistory() {
      const value = await api('measure-history');
      if (!isMeasureHistory(value)) throw new DashboardError('Invalid measure history.');
      return value;
    },
    local: {
      async startSession() {
        const nonce = /^#session=([\w-]+)$/.exec(location.hash)?.[1];
        if (!nonce) return false;
        history.replaceState(null, '', location.pathname + location.search);
        try {
          const opened = await api<{ session: string }>('session', 'POST', { nonce });
          keep(opened.session);
        } catch { /* Already used links may still have a valid session. */ }
        return true;
      },
      profiles: async () => (await api<{ profiles: ConnectedProfile[] }>('profiles')).profiles,
      preferences: () => api('preferences'),
      setPreferences: (localCredentials) => api('preferences', 'PUT', { localCredentials }),
      variables: () => api('variables'),
      storedLogins: () => api('stored-logins'),
      check: (body) => submit('profiles/check', body),
      add: (body) => submit('profiles', body),
      quickAdd: (which) => api('profiles/' + which, 'POST'),
      patch: (id, change) => api(profile(id), 'PATCH', change),
      remove: (id) => api(profile(id), 'DELETE', { confirmation: id }),
      keyStore: () => api('key-store'),
      teams: async (body) => (await api<{ teams: Array<{ id: string; name: string }> | null }>('teams', 'POST', body)).teams,
      setKeys: (id, keys, unchecked, scope) => api(profile(id) + '/keys', 'PUT', { ...(keys === 'variables' ? { fromVariables: true } : { keys }), ...(unchecked ? { unchecked } : {}), ...(scope ? { scope } : {}) }),
      removeKeys: (id) => api(profile(id) + '/keys', 'DELETE', { confirmation: id }),
      access: () => api('access'),
      askBrowser: () => api('browser-request', 'POST', {}, undefined, [409, 429]),
      async browserAnswer(request) {
        const { session, ...answer } = await asked(request, 'GET');
        if (answer.state === 'yes') keep(session);
        return answer;
      },
      showAgain: (request) => asked(request, 'POST', '/show'),
      stopAsking: (request) => asked(request, 'DELETE'),
      browsers: () => api('browsers'),
      dropBrowsers: async (which) => (await (which === 'others' ? api<{ removed: string[] }>('browsers', 'DELETE', { confirmation: 'others' }) : api<{ removed: string[] }>('browsers/' + pathId(which), 'DELETE'))).removed,
      restoreBrowsers: async (ids) => (await api<{ restored: string[] }>('browsers/restore', 'POST', { ids })).restored,
      loginStart: () => api('login-start'),
      setLoginStart: (on) => api('login-start', 'PUT', { on }),
      endLoginOffer: () => api('login-start', 'PUT', { offerAnswered: true }),
      collector: (id, install) => api(profile(id) + '/collector', install ? 'POST' : 'DELETE'),
      reset: (id, idempotencyKey) => api(profile(id) + '/reset', 'POST', { idempotencyKey }),
      clearHistory: () => api('history', 'DELETE'),
      startLogin: (label) => api('connections', 'POST', { label }),
      activeLogin: async () => (await api<{ connection: Connection | null }>('connections/active')).connection,
      login: (id) => api('connections/' + pathId(id)),
      cancelLogin: (id) => api('connections/' + pathId(id) + '/cancel', 'POST'),
    },
  };
}
