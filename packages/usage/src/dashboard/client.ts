import { browserClient, sessionStorageFor } from '@subset.dev/local-access/browser-client';
import type { BrowserClient } from '@subset.dev/local-access/browser-client';
export type { Access, AllowedBrowsers } from '@subset.dev/local-access/browser-client';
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
export interface LocalActions extends BrowserClient {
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
  const { key, keep } = sessionStorageFor(sessionKeyName);
  async function api<T>(path: string, method = 'GET', body?: object, more?: Record<string, string>, allow: number[] = [], signal?: AbortSignal): Promise<T> {
    const response = await send('/api/' + path, {
      method, cache: 'no-store', redirect: 'error', signal,
      headers: { 'X-Subset-Request': '1', 'X-Subset-Session': key(), ...(body ? { 'Content-Type': 'application/json' } : {}), ...more },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => { signal?.throwIfAborted(); throw new DashboardError('Subset Usage isn’t running. Start it again in the terminal, then try again.', 'stopped'); });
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
      ...browserClient(api, keep, pathId),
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
