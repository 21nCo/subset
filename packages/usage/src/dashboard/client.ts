import { credentialEnvAllowed, readUsageStatus, type UsageAccount, type UsageProvider, type UsageStatus } from '../index.js';
import { isUsageHistory, type UsageHistory } from '../history.js';
import { isMeasureHistory, type MeasureHistory } from '../measure-history.js';
import { catalog } from '../providers/catalog.js';

export interface ConnectedProfile {
  id: string; label: string; provider: UsageProvider; managed: boolean; current: boolean;
  login?: string; entryId?: string; pinned?: true; hidden?: true;
  credentials?: Record<string, string>; scope?: string; collectCommand?: string;
  claudeConfigDir?: string; defaultClaude?: boolean; claudeSettingsFile?: string; claudeLaunchCommand?: string;
  factoryHome?: string; apiKeyConfigured?: boolean; factoryLaunchCommand?: string;
  collector?: {
    state: 'installed' | 'not-installed' | 'replaced' | 'other-account' | 'missing-directory' | 'unreadable' | 'manual';
    settingsFile: string | null; chained: boolean; existing?: boolean; otherAccount?: string;
    lastRun?: { at: string; result: 'saved' | 'no-quota' | 'wrong-directory' } | null; installedAt?: string | null;
  };
}
export interface Connection {
  id: string; authUrl?: string | null; state: 'starting' | 'pending' | 'validating' | 'connected' | 'cancelled' | 'error';
  error?: string | null;
}
export interface Preferences { localCredentials: boolean; localCredentialsChosen: boolean }
export type StoredLogins = Record<string, Array<{ kind: string; entryId?: string; email?: string }>>;
export type Variables = Record<string, Record<string, string[]>>;
export type Changes = { label?: string; hidden?: boolean; pinned?: boolean };
export interface Addition {
  provider: Exclude<UsageProvider, 'unknown'>; label?: string; credentials?: Record<string, string>; scope?: string;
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
  status(): Promise<Snapshot | void>;
  history?(): Promise<UsageHistory>;
  measureHistory?(): Promise<MeasureHistory>;
  local?: LocalActions;
}
export class DashboardError extends Error {}
/** The server names the command it was started with. Anything that is not such a name is left out. */
const sessionMessage = (command: unknown) => `This page has no dashboard session. ${typeof command === 'string'
  && /^subset[ -][a-z0-9-]{1,40}$/.test(command) ? `Run "${command}"` : 'Start Usage'} again to reopen the dashboard.`;
export const sessionKeyName = 'subset-usage.session';
const pathId = (id: string) => {
  if (!/^[\w-]{1,64}$/.test(id)) throw new DashboardError('Invalid account ID.');
  return id;
};

export function validAddition(body: Addition) {
  if (!Object.hasOwn(catalog, body.provider)) return false;
  const { credentials, scopeField } = catalog[body.provider];
  const fields = body.credentials ?? {};
  return credentials.every(({ required, slot }) => !required || Object.hasOwn(fields, slot))
    && Object.entries(fields).every(([slot, name]) => credentialEnvAllowed(body.provider, name, slot))
    && (body.scope === undefined ? !scopeField?.required : !!scopeField && !/[/\\?#\p{Cc}]/u.test(body.scope)
      && new RegExp(scopeField.pattern).test(body.scope));
}

export function httpClient(send: typeof fetch = fetch): Required<UsageClient> {
  let unstored = '';
  const key = () => {
    try { return localStorage.getItem(sessionKeyName) ?? unstored; } catch { return unstored; }
  };
  async function api<T>(path: string, method = 'GET', body?: object): Promise<T> {
    const response = await send('/api/' + path, {
      method, cache: 'no-store', redirect: 'error',
      headers: { 'X-Subset-Request': '1', 'X-Subset-Session': key(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 401) throw new DashboardError(sessionMessage((await response.json().catch(() => null))?.command));
    const data = await response.json().catch(() => null);
    // The local service returns its own allowlisted messages. Never forward fetch exceptions.
    if (!response.ok || !data) throw new DashboardError(typeof data?.error === 'string' ? data.error : 'Account service is unavailable.');
    return data;
  }
  const submit = <T>(path: string, body: Addition) => validAddition(body)
    ? api<T>(path, 'POST', body) : Promise.reject(new DashboardError('Check the variable name and ID.'));
  const profile = (id: string) => 'profiles/' + pathId(id);
  return {
    async status() {
      const read = readUsageStatus(await api('status'));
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
          if (typeof opened.session === 'string' && opened.session) {
            unstored = opened.session;
            localStorage.setItem(sessionKeyName, unstored);
          }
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
