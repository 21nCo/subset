import { credentialEnvAllowed } from '@subset.dev/usage-core';
import { withConsent } from '@subset.dev/usage-core/local-auth';
import { measuresOf } from '@subset.dev/usage-core/measures';
import { adapterFor } from '@subset.dev/usage-core/providers/registry';
import { buildAccount } from '@subset.dev/usage-core/providers/account';
import { prepareRequests } from '@subset.dev/usage-core/providers/request';
import { referencesOf } from './stored-keys.mjs';

const minute = 60_000;
/** So long callers share a read that is not used again after that: long enough for several that come together. */
const togetherMs = 2_000;
const kindOf = (error) => error.kind ?? (/rate_limited$/.test(error.code) ? 'rate_limited' : undefined);

function delay(error, interval, shortRefusal) {
  if (error.kind === 'missing_key' || error.kind === 'newer_version') return 0;
  if (Number.isFinite(error.retryAfterMs)) return Math.min(86_400_000, Math.max(0, error.retryAfterMs));
  if (error.kind === 'rate_limited') return 5 * minute;
  if (error.kind === 'key_rejected') return shortRefusal ? minute : 10 * minute;
  return Math.min(interval, minute);
}

// Key adapters already combined good and failed parts. Older readers give one answer.
function afterRead(result, previous, interval, options, now) {
  if (result.provider === 'codex-chatgpt' && result.errors.some(({ code }) => code === 'unauthorized')) {
    return { account: { ...result, observedAt: null, nextReadAt: null }, wait: 0, failed: true };
  }
  const errors = result.errors.map((error) => {
    const kind = kindOf(error);
    if (!kind) return error;
    const restart = options.variable && kind === 'key_rejected' && !error.message?.includes('and restart Subset');
    return { ...error, kind, ...(restart ? { message: error.message + (options.stored ? ' Check the key and replace it here.' : ' Check the key and restart Subset.') } : {}) };
  });
  const failures = result.failures ?? errors.filter((error) => error.kind || !result.observedAt)
    .map((error) => ({ ...error, retryAfterMs: result.retryAfterMs }));
  const wait = Math.max(0, ...failures.map((error) => delay(error, interval, options.shortRefusal)));
  const nextReadAt = wait ? new Date(now + wait).toISOString() : null;
  let account = result;
  if (!result.failures && failures.length && previous?.observedAt
    && !failures.some((error) => ['missing_key', 'newer_version', 'plan_required'].includes(error.kind))
    && (!result.email || result.email === previous.email)
    && (!result.workspaceId || result.workspaceId === previous.workspaceId)
    && !result.windows?.length && !result.spend && !result.balances?.length && result.state !== 'blocked') {
    const refused = failures.some((error) => error.kind === 'key_rejected');
    account = { ...previous, state: refused ? 'unauthorized' : previous.state === 'blocked' ? 'blocked' : 'partial' };
  }
  return { account: { ...account, errors, nextReadAt }, wait, failed: failures.length > 0 };
}

/**
 * One cache, including in-flight reads. forget also fences off a late answer after a reset.
 * `clock` measures ages and waits; unlike `now`, it goes on evenly when somebody sets the computer's clock.
 */
export function createThrottle({ now = Date.now, clock = now } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  async function throttled(key, interval, read, options = {}) {
    const at = clock();
    const entry = cache.get(key);
    if (entry?.until > at) return entry.account;
    if (inFlight.has(key)) return inFlight.get(key);
    const pauses = new Map(entry?.pauses);
    for (const [slot, until] of pauses) if (until <= at) pauses.delete(slot);
    let missedDeadline = false;
    const store = (result) => {
      const time = clock();
      const { account, failed, wait } = afterRead(result, entry?.account, interval, options, now());
      // A suppressed second call reports the same error without extending the original pause.
      for (const slot of result.rejectedSlots ?? []) if (!pauses.has(slot)) pauses.set(slot, time + 10 * minute);
      const normal = (missedDeadline ? time : at) + interval;
      const until = failed ? time + wait : account.observedAt ? normal : time + (options.unobservedMs ?? 0);
      if (inFlight.get(key) === shared) cache.set(key, { account, until, pauses });
      return account;
    };
    const pending = Promise.resolve().then(() => read(entry?.account, pauses)).then(store);
    const shared = options.deadlineMs
      ? withDeadline(pending, options.deadlineMs, () => { missedDeadline = true; return store(options.late()); })
      : pending;
    inFlight.set(key, shared);
    const finished = () => { if (inFlight.get(key) === shared) inFlight.delete(key); };
    pending.then(finished, finished);
    options.hold?.(pending);
    return shared;
  }
  throttled.forget = (key) => { cache.delete(key); inFlight.delete(key); };
  return throttled;
}

/** A deadline answers the caller. A read still running keeps its place until it actually finishes. */
export function createReadPool() {
  const queue = [];
  let active = 0;
  function start() {
    if (active >= 4 || !queue.length) return;
    active++;
    const { run, resolve, reject } = queue.shift();
    const pending = [];
    Promise.resolve().then(() => run((read) => pending.push(read))).then(resolve, reject)
      .then(() => Promise.allSettled(pending)).then(() => { active--; start(); });
  }
  return (run) => new Promise((resolve, reject) => { queue.push({ run, resolve, reject }); start(); });
}

function unavailable(profile, kind) {
  const timeout = kind === 'timeout';
  return {
    id: profile.id, label: profile.label, provider: profile.provider, source: 'Not read', plan: null,
    observedAt: null, state: 'unavailable', windows: [], resetCredits: null,
    errors: [{ kind, code: timeout ? 'read_timed_out' : kind, message: timeout
      ? 'Reading this account took too long. The next refresh shows it if the read has finished.'
      : 'Could not read this account.' }],
  };
}

const invalidMessage = {
  wrong_scope: 'Check the team, organization or workspace ID.',
  missing_key: 'The required variable is not set.',
  key_rejected: 'Check the key and restart Subset.',
};

const unusable = 'The system\'s key store cannot be used here.';
const lostKey = {
  removed: { code: 'key_removed', message: 'The key was removed. Paste a new one.' },
  gone: { code: 'key_gone', message: 'The key is no longer in the system\'s key store. Paste it again.' },
  locked: { code: 'key_store_locked', message: 'The system\'s key store is locked, or its window is still waiting for an answer. Answer or close the window, unlock the store and refresh.' },
  refused: { code: 'key_store_refused', message: 'The system\'s key store refused access or could not show its window. Refresh at the computer itself, and allow it when you are asked.' },
  unavailable: { code: 'key_store_unavailable', message: unusable },
  // macOS does not say which of these it was.
  failed: { code: 'key_store_failed', message: 'The system\'s key store did not give the key. It may be locked, the password may have been wrong, or access was not allowed. Unlock it, refresh, and allow it when you are asked.' },
};
const lostError = (reason) => ({ ...(lostKey[reason] ?? lostKey.failed), kind: 'missing_key' });
// The key is still there, so what it last read is still this account's.
const passing = (reason) => ['locked', 'refused', 'failed'].includes(reason);

/** The answer for an account that cannot be asked, because the key it needs is not there. */
function withoutKey(profile, reason, previous) {
  const error = lostError(reason);
  const last = passing(reason) && previous?.observedAt ? previous : unavailable(profile, 'missing_key');
  return { ...last, state: 'unauthorized', errors: [error], failures: [{ ...error, retryAfterMs: null }], rejectedSlots: [] };
}

/** Keeps what an optional key read before the store was locked. */
function withLastParts(adapter, result, missing, previous) {
  const slots = missing.filter(({ reason }) => passing(reason)).map(({ slot }) => slot);
  if (!slots.length || !previous?.observedAt || (result.identity && previous.identity && result.identity !== previous.identity)) return result;
  const dated = (item) => ({ ...item, asOf: item.asOf ?? previous.observedAt });
  return { ...result, parts: result.parts.map((part) => {
    const old = slots.includes(adapter.calls.find(({ id }) => id === part.callId)?.keySlot)
      && previous.parts?.find(({ callId }) => callId === part.callId);
    // `skipped`: it does not count as read now.
    return old && (old.measures.length || old.windows?.length)
      ? { ...old, skipped: true, measures: old.measures.map(dated), windows: old.windows?.map(dated) } : part;
  }) };
}

/** A stored key is replaced on the page, and never by a restart. */
function withStoredTexts(adapter, account, result, stored, missing) {
  const refused = result.parts.filter(({ callId, error }) => error?.kind === 'key_rejected'
    && [undefined, ...stored].includes(adapter.calls.find(({ id }) => id === callId)?.keySlot)).map(({ error }) => error.message);
  const errors = account.errors.map((error) => error.kind === 'key_rejected' && refused.some((message) => error.message.startsWith(message))
    ? { ...error, message: error.message.replace('and restart Subset.', 'and replace it here.') } : error);
  return { ...account, errors: [...errors, ...missing.map(({ reason }) => lostError(reason))],
    state: missing.length && account.state === 'ok' ? 'partial' : account.state };
}

/** Present readers do not look for the key in an answer. */
function withoutEcho(profile, account, key) {
  const clean = { ...account };
  for (const field of ['plan', 'email']) if (clean[field]?.includes(key)) clean[field] = null;
  // Shorter than that it can be a part of Subset's own words.
  const { id, label, ...rest } = clean;
  const quoted = JSON.stringify(key).slice(1, -1);
  return key.length >= 8 && JSON.stringify(rest).includes(quoted) ? unavailable(profile, 'bad_answer') : clean;
}

/**
 * Shared by status calls for the life of this host. Each key reader serializes its declared calls.
 * `keysFor(profile)` gives `{ env, missing: [{ slot, reason }] }` for an account with keys in the system's key store.
 */
export function createReader({ now = Date.now, clock = now, env = process.env, fetch, lookup = adapterFor, deadlineMs = 90_000, keysFor } = {}) {
  const throttled = createThrottle({ now, clock });
  const schedule = createReadPool();
  const current = new Map();
  function forget(id) {
    if (current.has(id)) throttled.forget(current.get(id));
    current.delete(id);
  }

  async function read(profile, context = {}) {
    const { id, label, provider } = profile;
    const adapter = lookup(provider);
    if (!adapter) return { ...unavailable(profile, 'newer_version'), provider: 'unknown', state: 'unsupported',
      errors: [{ code: 'newer_version', kind: 'newer_version', message: 'Needs a newer Subset' }], nextReadAt: null };
    const { minIntervalMs } = adapter;
    const late = () => unavailable(profile, 'timeout');
    // Once the switch was off, this read never uses the sign-in again.
    let off = false;
    const switchedOff = async () => { if (context.localCredentials && context.canReadLocal && !await context.canReadLocal(profile)) off = true; return off; };
    const requireLocal = async () => { if (await switchedOff()) throw new Error('Local sign-ins are off.'); };
    const result = await schedule(async (hold) => {
      const cached = (own, interval, run, options) => {
        const key = JSON.stringify([provider, id, own]);
        if (current.get(id) !== key) { forget(id); current.set(id, key); }
        return throttled(key, interval, async (...args) => {
          try { return await withConsent(requireLocal, () => run(...args)); } catch { return unavailable(profile, 'bad_answer'); }
          finally { if (await switchedOff()) throttled.forget(key); }
        }, { deadlineMs, late, hold, ...options });
      };
      const stored = keysFor ? referencesOf(profile).map(([slot]) => slot) : [];
      if (adapter.kind === 'key') {
        const paused = new Set();
        // Each stored key has a reference of its own, so the cache can be asked before the key store is.
        const prepared = prepareRequests(adapter, profile, { now, env, fetch, paused });
        return cached([prepared.fingerprint, adapter.cacheKey?.(profile)], minIntervalMs, async (previous, pauses) => {
          for (const slot of pauses.keys()) paused.add(slot);
          const { env: own, missing } = stored.length ? await keysFor(profile) : { missing: [] };
          const lost = missing.find(({ slot }) => adapter.info.credentials.find((field) => field.slot === slot)?.required !== false);
          if (lost) return withoutKey(profile, lost.reason, previous);
          const { invalid: kind, context: requests } = stored.length ? prepareRequests(adapter, profile, { now, env: own, fetch, paused }) : prepared;
          const probe = context.probe && { ...requests, async request(id, args) {
            const answer = await requests.request(id, args);
            context.probe.set(id, answer.ok);
            return answer;
          } };
          const answer = kind ? { parts: [{ callId: '', measures: [], error: { kind, message: invalidMessage[kind], retryAfterMs: null } }] }
            : await adapter.read(profile, probe || requests);
          if (!stored.length) return buildAccount(adapter, profile, answer, now(), previous);
          const result = withLastParts(adapter, answer, missing, previous);
          return withStoredTexts(adapter, buildAccount(adapter, profile, result, now(), previous), result, stored, missing);
        });
      }
      const localCredentials = context.localCredentials && (!context.canReadLocal || await context.canReadLocal());
      const ctx = { ...context, localCredentials, now, throttled: cached, forgetLive: () => forget(id) };
      const own = await adapter.cacheKey(profile, ctx);
      if (own === null) {
        const pending = withConsent(requireLocal, () => adapter.read(profile, ctx)).catch(() => unavailable(profile, 'bad_answer'));
        hold(pending);
        return withDeadline(pending, deadlineMs, late);
      }
      const variable = profile.credentialEnv;
      const set = credentialEnvAllowed(provider, variable) && Object.hasOwn(env, variable) && !!env[variable];
      return cached([own, variable, set], await adapter.reusable?.(profile, ctx) === false ? Math.min(togetherMs, minIntervalMs) : minIntervalMs, async (previous) => {
        if (!stored.length) return adapter.read(profile, ctx);
        // An account that names a key reads only that key's account, also where a key is optional.
        const { env: keyed, missing } = await keysFor(profile);
        if (missing.length) return withoutKey(profile, missing[0].reason, previous);
        return withoutEcho(profile, await adapter.read(profile, { ...ctx, env: keyed }), keyed[variable]);
      }, { variable, stored: stored.length > 0, shortRefusal: adapter.shortRefusal?.(profile) });
    });
    return { nextReadAt: null, ...result, id, label, staleAfterMs: Math.max(5 * minute, 2 * minIntervalMs) };
  }
  return { read, forget, schedule };
}

export function withDeadline(read, ms, late) {
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(late()), ms); });
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer));
}

/** Try another tool after a failed read even when the throttle retained earlier windows. */
export async function withFallback(owner, read, tool) {
  if (owner.state === 'blocked' || owner.errors.some((error) => kindOf(error) === 'rate_limited')
    || (owner.windows.length && !owner.nextReadAt && ['ok', 'partial'].includes(owner.state))) return owner;
  const other = await read();
  if (!other.windows.length || (owner.windows.length && other.nextReadAt
    && Date.parse(other.observedAt) <= Date.parse(owner.observedAt))) return owner;
  const measures = measuresOf(owner).map((measure) => ({ ...measure, asOf: measure.asOf ?? owner.observedAt }));
  return { ...owner, ...(measures.length ? { measures } : {}),
    windows: other.windows, observedAt: other.observedAt, plan: owner.plan ?? other.plan,
    state: owner.state === 'unauthorized' && owner.nextReadAt ? 'unauthorized' : other.state,
    source: owner.source + ', read through ' + tool, errors: owner.errors };
}

/** Match only within the provider. No private fields or per-call hints cross the status boundary. */
export function publicAccounts(accounts, spendDays) {
  const seen = new Map();
  return accounts.map(({ identity, spendDays: days, workspaceId, retryAfterMs, parts, failures, rejectedSlots, sameAs, ...account }) => {
    if (days && spendDays) Object.defineProperty(spendDays, account.id, { value: days, enumerable: true, configurable: true });
    if (identity) {
      const key = JSON.stringify([account.provider, identity]);
      if (seen.has(key)) account.sameAs = seen.get(key);
      else seen.set(key, account.id);
    }
    account.errors = account.errors.map(({ code, message, kind }) => ({ code, message, ...(kind ? { kind } : {}) }));
    return account;
  });
}
