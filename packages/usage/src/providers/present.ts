import { isAbsolute, resolve } from 'node:path';
import type { KnownUsageProvider, SnapshotProfile, UsageAccount } from '../index.js';
import { retryAfterOf } from '../local-auth.js';
import { readSnapshotProfile } from '../snapshots.js';
import { readStoredLoginProfile, type StoredLoginProfile } from '../stored-logins.js';
import type { ClaudeProfile, ErrorKind, PresentAdapter, ProviderInfo } from './types.js';

export type Stored = Record<string, unknown>;
export const absolute = (path: unknown) => typeof path === 'string' && isAbsolute(path) ? resolve(path) : null;
export const validEnv = (name: unknown): name is string => typeof name === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(name);
export const validEntryId = (value: unknown) => value === undefined || (typeof value === 'string' && /^\d{1,12}$/.test(value));

type Base = { id: string; label: string; provider: KnownUsageProvider; managed: boolean };
export function baseProfile(value: unknown, info: ProviderInfo): Base | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { id, label = '', provider, managed } = value as Stored;
  if (provider !== info.id || typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)
    || typeof label !== 'string' || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) return null;
  return { id, label, provider: info.id, managed: managed === true };
}

export function snapshotProfile(info: ProviderInfo, value: unknown, config: boolean): ClaudeProfile | null {
  const base = baseProfile(value, info);
  const item = value as Stored;
  const snapshotFile = base && absolute(item.snapshotFile);
  if (!base || !snapshotFile) return null;
  const result = { ...base, provider: info.id as SnapshotProfile['provider'], snapshotFile };
  if (item.claudeConfigDir === undefined) return result;
  const claudeConfigDir = config && absolute(item.claudeConfigDir);
  return claudeConfigDir ? { ...result, claudeConfigDir } : null;
}

export function toolProfile<T extends 'amp' | 'devin' | 'cursor-local'>(info: ProviderInfo, provider: T, value: unknown) {
  const base = baseProfile(value, info);
  if (!base) return null;
  const { credentialEnv } = value as Stored;
  if (credentialEnv !== undefined && !validEnv(credentialEnv)) return null;
  return { ...base, provider, managed: false, ...(credentialEnv ? { credentialEnv } : {}) };
}

export const toolSource = (account: { provider: string; credentialEnv?: string }) =>
  JSON.stringify([account.provider, account.credentialEnv]);

export function needsLocal(profile: { id: string; label: string; provider: KnownUsageProvider }, tool: string): UsageAccount {
  return {
    id: profile.id, label: profile.label, provider: profile.provider, source: tool + ' sign-in', plan: null,
    observedAt: null, state: 'unauthorized', windows: [], resetCredits: null,
    errors: [{ code: 'local_sign_ins_off', kind: 'missing_key', message: "Turn on local sign-ins in Settings to read " + tool + "'s stored login." }],
  };
}

type Codes = Partial<Record<string, ErrorKind>>;
export function classified(account: UsageAccount, codes: Codes): UsageAccount {
  return { ...account, errors: account.errors.map((error) => {
    const kind = error.kind ?? codes[error.code];
    return kind ? { ...error, kind } : error;
  }) };
}

export async function readSnapshot(profile: SnapshotProfile) {
  return classified(await readSnapshotProfile(profile), {
    invalid_observation: 'bad_answer', invalid_snapshot: 'bad_answer', missing_quota: 'bad_answer',
    snapshot_too_large: 'bad_answer', snapshot_mismatch: 'bad_answer', snapshot_read_failed: 'bad_answer',
  });
}

// Older readers fold several transport failures into one code. Preserve the code,
// but capture the HTTP hint before the reader discards it.
export async function withHints(read: (send: typeof fetch) => Promise<UsageAccount>, codes: Codes): Promise<UsageAccount> {
  let retryAfterMs: number | null = null;
  let status: number | undefined;
  let timedOut = false;
  const result = await read(async (url, init) => {
    try {
      const response = await globalThis.fetch(url, init);
      status = response.status;
      if (!response.ok) retryAfterMs = retryAfterOf(response.headers.get('Retry-After'));
      return response;
    } catch {
      status = undefined;
      timedOut = !!init?.signal?.aborted;
      throw new Error('Usage request failed.');
    }
  });
  const account = classified(result, codes);
  if (!account.observedAt) {
    for (const [index, error] of account.errors.entries()) {
      if (result.errors[index].kind) continue;
      if (timedOut) error.kind = 'timeout';
      else if (status === 429) error.kind = 'rate_limited';
      else if (status && status >= 200 && status < 300 && error.kind === 'provider_down') error.kind = 'bad_answer';
    }
    if (retryAfterMs !== null) Object.assign(account, { retryAfterMs });
  }
  return account;
}

export function loginAdapter(info: ProviderInfo, loginKinds: StoredLoginProfile['login'][]): PresentAdapter<StoredLoginProfile> {
  return {
    info, kind: 'present', setup: 'login', loginKinds, minIntervalMs: 120_000,
    parseAccount(value) {
      const base = baseProfile(value, info);
      if (!base) return null;
      const { login, entryId, dataDir } = value as Stored;
      const dir = absolute(dataDir);
      if (!loginKinds.includes(login as StoredLoginProfile['login']) || !validEntryId(entryId) || (dataDir !== undefined && !dir)) return null;
      return { ...base, provider: info.id as StoredLoginProfile['provider'], managed: false,
        login: login as StoredLoginProfile['login'], ...(entryId ? { entryId: String(entryId) } : {}), ...(dir ? { dataDir: dir } : {}) };
    },
    sourceKey: (p) => JSON.stringify([p.provider, p.login, p.dataDir, p.entryId]),
    cacheKey: (p, ctx) => ctx.localCredentials ? ctx.login(p.id)?.identity ?? 'none' : 'off',
    async read(p, ctx) {
      if (!ctx.localCredentials) return needsLocal(p, info.name);
      return withHints((fetch) => readStoredLoginProfile(p, { entries: ctx.entries, fetch, now: ctx.now }), {
        stored_login_missing: 'missing_key', stored_login_unreadable: 'bad_answer', stored_login_request_failed: 'provider_down',
        stored_login_expired: 'key_rejected', stored_login_relogin: 'key_rejected', stored_login_unclear: 'key_rejected', claude_sign_in_unclear: 'key_rejected', chatgpt_unauthorized: 'key_rejected',
        claude_unauthorized: 'key_rejected', chatgpt_request_failed: 'provider_down', claude_request_failed: 'provider_down',
        chatgpt_rate_limited: 'rate_limited', claude_rate_limited: 'rate_limited', missing_limits: 'bad_answer', missing_quota: 'bad_answer',
      });
    },
  };
}
