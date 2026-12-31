// A key reader exports adapter = keyAdapter(info, calls, intervalMs, read).
// In read(account, ctx), use only ctx.hasKey and ctx.request(callId). Return
// one part per call, including missing entries for the measures a failed call
// would have supplied. Keep error messages local and run labels through cleanLabel.
import type { KnownUsageProvider, SnapshotProfile, UsageAccount, UsageWindow } from '../index.js';
import type { ErrorKind, Measure, MissingMeasure, SpendDay } from '../measures.js';
import type { ClaudeAuthStatus } from '../claude.js';
import type { StoredEntriesReader } from '../stored-logins.js';
export type { ErrorKind, Measure, MissingMeasure, SpendDay } from '../measures.js';

export interface KeyAccount {
  id: string;
  label: string;
  provider: KnownUsageProvider;
  credentials: Record<string, string>;
  scope?: string;
}
export type ClaudeProfile = SnapshotProfile & { claudeConfigDir?: string };

export type Slot = string;
export interface ProviderInfo {
  id: KnownUsageProvider; name: string; mark: string;
  category: 'coding' | 'sandbox' | 'hosting' | 'ai' | 'saas';
  signIn: 'cli' | 'snapshot' | 'local-login' | 'env-key';
  docs?: string;
  /** Where the provider makes this key, and how, in its own names for menus. The form and the README both show it. */
  getKey?: { url: string; steps: string[] };
  scopeHelp?: string;
  credentials: Array<{ slot: Slot; label: string; suggestedEnv: string;
                       envWords: string; required: boolean; alsoAllows?: string }>;
  scopeField?: { label: string; pattern: string; required: boolean;
                 whenEmpty?: string };
  offers: Record<'quota' | 'credit' | 'spend' | 'budget' | 'entitlement',
                 'yes' | 'part' | 'no'>;
}

export interface DeclaredCall {
  id: string;
  method: 'GET' | 'POST';
  url: string;
  query?: Record<string, string>;
  openQuery?: string[];
  body?: string;
  keySlot: Slot;
  auth: { header: string; scheme: 'Bearer' | null };
  headers?: Record<string, string>;
  maxBytes?: number;
  format?: 'json' | 'lines';
  waitHeader?: { name: string; unit: 'seconds' | 'milliseconds' };
  errorCodeAt?: string[];
}

export type Answer =
  | { ok: true; json: unknown }
  | { ok: false; kind: ErrorKind; status: number | null; retryAfterMs: number | null;
      code: string | null };

export interface ReadContext {
  hasKey(slot: Slot): boolean;
  now(): number;
  request(callId: string, options?: {
    query?: Record<string, string>;
    onLine?: (row: unknown) => void;
  }): Promise<Answer>;
}

export interface ReadPart {
  callId: string;
  measures: Measure[];
  windows?: UsageWindow[];
  missing?: MissingMeasure[];
  blocked?: boolean;
  skipped?: true;
  error?: { kind: ErrorKind; message: string; retryAfterMs: number | null };
}
export interface ReadResult {
  parts: ReadPart[];
  plan?: string | null;
  identity?: string;
  spendDays?: SpendDay[];
}
export interface AdapterBase<P> {
  info: ProviderInfo;
  minIntervalMs: number;
  parseAccount(stored: unknown): P | null;
  sourceKey(account: P): string;
}
export interface KeyAdapter<P = KeyAccount> extends AdapterBase<P> {
  kind: 'key';
  calls: readonly DeclaredCall[];
  cacheKey?(account: P): string;
  read(account: P, ctx: ReadContext): Promise<ReadResult>;
}
export interface PresentAdapter<P> extends AdapterBase<P> {
  kind: 'present';
  setup: 'home' | 'snapshot' | 'member' | 'optional-home' | 'tool' | 'login';
  loginKinds?: readonly string[];
  collector?: 'config' | 'shared';
  reset?: (profile: P, options: { idempotencyKey: string }) => Promise<string>;
  shortRefusal?(profile: P): boolean;
  cacheKey(account: P, ctx: PresentContext): string | null | Promise<string | null>;
  /** False when a new sign-in cannot be seen from here, so a read serves only the callers of the same moment. */
  reusable?(account: P, ctx: PresentContext): Promise<boolean>;
  read(account: P, ctx: PresentContext): Promise<UsageAccount>;
}
export interface PresentContext {
  localCredentials: boolean;
  entries: StoredEntriesReader;
  login(accountId: string): { identity: string; email?: string | null; workspace?: string | null } | null;
  claudeAuth(configDir: string): { value: Promise<ClaudeAuthStatus | null>; at: number };
  bindClaudeIdentity(account: ClaudeProfile, snapshot: UsageAccount, auth: ClaudeAuthStatus | null, at: number): Promise<UsageAccount>;
  throttled<T>(key: string, minIntervalMs: number, read: () => Promise<T>, options?: {
    deadlineMs: number; late: () => T; shortRefusal: boolean; unobservedMs: number;
  }): Promise<T>;
  forgetLive(): void;
  now(): number;
  /** Holds this account's stored key under its reference. Without it a reader uses process.env. */
  env?: NodeJS.ProcessEnv;
}
