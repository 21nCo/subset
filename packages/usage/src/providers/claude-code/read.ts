import { claudeBuiltInConfigDir, withClaudeAuth } from '../../claude.js';
import { readClaudeOAuthUsage } from '../../claude-oauth.js';
import { readSnapshot, snapshotProfile, withHints } from '../present.js';
import type { ClaudeProfile, PresentAdapter, PresentContext } from '../types.js';
import type { UsageAccount } from '../../index.js';
import { info } from './info.js';

const interval = 300_000;

export function newestUsage(snapshot: UsageAccount, live: UsageAccount): UsageAccount {
  if (live.observedAt && !snapshot.windows.length && live.errors.every(({ code }) => code === 'missing_quota')) return { ...live, plan: live.plan ?? snapshot.plan };
  const newer = live.windows.length && (!snapshot.windows.length || !snapshot.observedAt
    || (live.observedAt && Date.parse(live.observedAt) >= Date.parse(snapshot.observedAt)));
  if (newer) return { ...live, plan: live.plan ?? snapshot.plan };
  if (!live.errors.length) return snapshot;
  const state = live.state === 'unauthorized' ? live.state : snapshot.windows.length ? 'partial' : live.state;
  return { ...snapshot, state, nextReadAt: live.nextReadAt,
    errors: [...live.errors, ...snapshot.errors.filter((e) => e.code !== 'claude_awaiting_snapshot')] };
}

async function read(profile: ClaudeProfile, ctx: PresentContext): Promise<UsageAccount> {
  const dir = profile.claudeConfigDir;
  if (!dir) return readSnapshot(profile);
  if (!ctx.localCredentials) {
    ctx.forgetLive();
    return ctx.bindClaudeIdentity(profile, await readSnapshot(profile), null, 0);
  }
  // Ask the CLI first so it can refresh its own sign-in. Always load a new snapshot.
  const { value, at } = ctx.claudeAuth(dir);
  const auth = await value;
  const snapshot = await ctx.bindClaudeIdentity(profile, await readSnapshot(profile), auth, at);
  const fallback = withClaudeAuth(snapshot, auth);
  const identityError = snapshot.errors.find((error) => error.code === 'claude_identity_changed');
  if (identityError && auth?.loggedIn) fallback.errors = [identityError];
  if (auth && (!auth.loggedIn || auth.authMethod !== 'claude.ai')) {
    ctx.forgetLive();
    return fallback;
  }

  const empty: UsageAccount = { id: profile.id, provider: info.id, label: profile.label, source: 'Claude usage (local sign-in)',
    state: 'unavailable', observedAt: null, windows: [], resetCredits: null, plan: null, errors: [] };
  const live = await ctx.throttled<UsageAccount>(auth?.email ?? '', interval, () => withHints(async (fetch) => {
    const result = await readClaudeOAuthUsage({ ...profile, claudeConfigDir: dir }, { isDefault: dir === claudeBuiltInConfigDir(), fetch, now: ctx.now });
    if (result.kind === 'ok') return result.account;
    if (result.kind === 'no-credential') return empty;
    return { ...empty, state: result.state, errors: [{ code: result.code, message: result.message }], retryAfterMs: result.retryAfterMs };
  }, {
    claude_unauthorized: 'key_rejected', claude_token_expired: 'key_rejected', claude_sign_in_unclear: 'key_rejected', claude_rate_limited: 'rate_limited',
    claude_request_failed: 'provider_down', missing_quota: 'bad_answer',
  }), { shortRefusal: true, unobservedMs: 60_000, deadlineMs: 75_000, late: () => ({ ...empty, errors: [
    { code: 'read_timed_out', kind: 'timeout', message: 'Reading this account took too long. The next refresh shows it if the read has finished.' },
  ] }) });
  return newestUsage(fallback, auth?.email ? { ...live, email: auth.email } : live);
}

export const adapter: PresentAdapter<ClaudeProfile> = {
  info, kind: 'present', setup: 'snapshot', collector: 'config', minIntervalMs: interval,
  parseAccount: (value) => snapshotProfile(info, value, true),
  sourceKey: (p) => p.snapshotFile,
  cacheKey: () => null,
  read,
};
