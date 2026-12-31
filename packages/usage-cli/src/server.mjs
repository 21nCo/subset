import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUsageStatus, credentialEnvAllowed, HARNESS_PROVIDERS } from '@subset.dev/usage-core';
import { catalog } from '@subset.dev/usage-core/providers/catalog';
import { adapterFor } from '@subset.dev/usage-core/providers/registry';
import { claudeBuiltInConfigDir, readClaudeAuthStatus } from '@subset.dev/usage-core/claude';
import { withConsent } from '@subset.dev/usage-core/local-auth';
import { listStoredLogins, memoizedStoredLogins, storedLoginAccount } from '@subset.dev/usage-core/stored-logins';
import { emptyUsageHistory, isUsageHistory, recordUsageHistory, removeHistoryAccount } from '@subset.dev/usage-core/history';
import { emptyMeasureHistory, isMeasureHistory, recordMeasureHistory, removeMeasureAccount } from '@subset.dev/usage-core/measure-history';
import { measuresOf } from '@subset.dev/usage-core/measures';
import { busy, full, marksOf, maxAccounts } from './key-accounts.mjs';
import { collectorOffAfterFailedRemoval, createAccounts, independentUsage, localSignInsOff } from './accounts.mjs';
import { browserName, cookieName, createBrowsers, createRequests, outlivesProgram } from '@subset.dev/local-access/browsers';
import { confirmBrowser } from '@subset.dev/local-access/confirm';
import { claimServe } from './instance.mjs';
import { askOnce, createKeyStore } from './key-store.mjs';
import { createLoginStart, needsInstall, notOurs } from './login-start.mjs';
import { createReader, publicAccounts, withFallback } from './reads.mjs';
import { removeOpeningPages, writeOpeningPage } from './opening-page.mjs';
import { ownFolder, ownSignIns, removeForeignCollectors, safeAbove } from './own-folder.mjs';
import { createLinks } from '@subset.dev/local-access/links';
import { attachFirstName, createHosts, isOwnLink, removesWorker } from '@subset.dev/local-access/plain-name';
import { readStateFile, setAsidePrefix, valueToReplace, writeStateFile } from '@subset.dev/local-access/state-files';
import { accountKeyLeft, credentialsOf, keyMessages } from './stored-keys.mjs';
import { vercelTeams } from './vercel-teams.mjs';

// Source (src/server.mjs) and bundle (dist/cli.mjs) both sit one level below the package root.
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const webOption = process.argv.indexOf('--web-dir');
const webValue = webOption > 0 ? process.argv[webOption + 1] : undefined;
if (webOption > 0 && (!webValue || webValue.startsWith('--'))) { process.stderr.write('--web-dir needs a path.\n'); process.exit(2); }
const web = resolve(webValue ?? process.env.SUBSET_USAGE_WEB_DIR ?? resolve(packageRoot, 'web'));
const profilesFile = resolve(process.env.SUBSET_USAGE_PROFILES_FILE ?? process.env.SUBSET_CODEX_PROFILES_FILE ?? resolve(homedir(), '.config/subset/codex-profiles.json'));
const dataDirectory = process.env.SUBSET_USAGE_DATA_DIR ? resolve(process.env.SUBSET_USAGE_DATA_DIR) : null;
// `claude auth status` can take seconds; reuse each directory's answer briefly. The live Claude
// read is throttled to five minutes anyway, so a token refresh by the CLI is never far behind.
const authCache = new Map();
/** The directory's sign-in answer, with `at`, when its query started. Null is a missing answer; it rejects once local sign-ins are off. */
function claudeAuthEntry(configDir) {
  const entry = authCache.get(configDir);
  if (entry && Date.now() - entry.at < 60_000) return entry;
  const value = readClaudeAuthStatus(configDir).then(async (answer) => { await requireLocal(); return answer; });
  const fresh = { at: Date.now(), value };
  authCache.set(configDir, fresh);
  value.catch(() => authCache.delete(configDir));
  return fresh;
}
const claudeAuth = (configDir) => claudeAuthEntry(configDir).value;
const keyStore = askOnce(createKeyStore());
const accounts = createAccounts({ profilesFile, keyStore, readClaudeAuth: claudeAuth, ...(dataDirectory ? {
  managedRoot: resolve(dataDirectory, 'codex-accounts'),
  snapshotRoot: resolve(dataDirectory, 'usage-snapshots'),
} : {}) });

const { canReadLocal, requireLocal } = accounts;
const dataRoot = dataDirectory ?? resolve(homedir(), '.local/share/subset');
const logFailure = (what, error) => process.stderr.write(`subset-usage: ${what} failed (${error?.code ?? error?.cause?.code ?? error?.cause?.name ?? error?.name ?? 'unknown'})\n`);

// The page tolerates an unreadable history. MCP distinguishes it from an empty one.
// Keep each file's queue independent so a failed write never prevents the other.
function historyStore(name, valid, empty, record, remove) {
  const file = resolve(dataRoot, name);
  let queue = Promise.resolve();
  const validStored = ({ independent, ...full } = {}) => valid(full) && (independent === undefined || valid(independent));
  async function stored() {
    const result = await readStateFile(file, (value) => value && validStored(value));
    if (result.state === 'ok') return result.value;
    if (result.state === 'missing') return empty();
    throw result.error;
  }
  const read = async () => (await visibleHistories(await stored()))[0];
  function update(change) {
    const writing = queue.then(async () => {
      const { independent = empty(), ...history } = await valueToReplace(file, (value) => value && validStored(value)) ?? empty();
      const next = await change(history, independent);
      if (next) await writeStateFile(file, JSON.stringify(next));
    });
    queue = writing.catch((error) => logFailure('saving ' + name, error));
    return writing;
  }
  function clear(allowed) {
    const clearing = queue.then(() => allowed).then(async () => {
      const names = await readdir(dataRoot);
      for (const entry of names) if (entry.startsWith(basename(setAsidePrefix(file)))) await rm(resolve(dataRoot, entry), { force: true });
      await rm(file, { force: true });
    });
    queue = clearing.catch(() => {});
    return clearing;
  }
  return {
    stored, load: () => read().catch(empty), clear, settled: () => queue,
    // A history error must not hide current usage. Explicit deletion reports it.
    record: (current, safe, days, wanted) => update(async (history, independent) => wanted() && ({
      ...record(history, await canReadLocal() ? current : safe, days),
      independent: record(independent, safe, days),
    })).catch(() => {}),
    remove: (id) => update((history, independent) => ({ ...remove(history, id), independent: remove(independent, id) })),
  };
}
const quotaHistory = historyStore('usage-history.json', isUsageHistory, emptyUsageHistory,
  (history, current) => recordUsageHistory(history, current), removeHistoryAccount);
const measureHistory = historyStore('usage-measures.json', isMeasureHistory, emptyMeasureHistory,
  (history, current, spendDays) => recordMeasureHistory(history, current, { spendDays }), removeMeasureAccount);
const histories = [quotaHistory, measureHistory];
async function visibleHistories(...stored) {
  const enabled = await canReadLocal();
  return stored.map(({ independent, ...full }) => {
    if (enabled) return full;
    const series = independent?.series ?? {};
    return { schemaVersion: 1, series,
      ...(JSON.stringify(series) !== JSON.stringify(full.series) ? { localSignInHistoryHidden: true } : {}) };
  });
}
// A slow status read that began before deletion must not restore deleted points.
const recording = new Set();
async function recordedStatus() {
  const removed = new Set();
  recording.add(removed);
  try {
    const spendDays = Object.create(null);
    const localCredentials = await canReadLocal();
    const independentIds = new Set();
    const aliases = new Set();
    const current = await status({ spendDays, localCredentials, independentIds, aliases });
    if (recording.has(removed)) {
      const kept = { ...current, accounts: current.accounts.filter(({ id }) => !removed.has(id) && !aliases.has(id)) };
      const safe = { ...kept, accounts: kept.accounts.filter(({ id }) => independentIds.has(id)) };
      await Promise.all(histories.map((history) => history.record(kept, safe, spendDays, () => recording.has(removed))));
    }
    return localCredentials && !await canReadLocal() ? status({ localCredentials: false }) : current;
  } finally { recording.delete(removed); }
}

const reader = createReader({ keysFor: accounts.keysFor, clock: () => performance.now() });
const checks = new Map();
const checkSalt = randomBytes(32);

/** A key is taken when the provider answered it and it reads something: also only a part, or when the account is over a limit. */
const accepted = ({ state, errors, gives }) => ['ok', 'partial', 'blocked'].includes(state)
  && !errors.some(({ kind }) => ['key_rejected', 'missing_key'].includes(kind) || (!gives.length && ['no_permission', 'plan_required', 'wrong_scope'].includes(kind)));

/** The Vercel teams for a pasted token or a variable, or null. The token is used for this one question only. */
async function teamsOf({ provider, keys, credentials } = {}) {
  const pasted = keys?.team;
  const name = pasted === undefined ? credentials?.team : 'VERCEL_TOKEN';
  if (typeof name !== 'string' || (pasted !== undefined && typeof pasted !== 'string')) return null;
  return vercelTeams({ id: 'teams', provider, credentials: { team: name } }, { env: pasted === undefined ? process.env : { [name]: pasted } });
}

function variables() {
  const names = Object.keys(process.env).sort();
  return Object.fromEntries(Object.values(catalog).filter((info) => info.credentials.length).map(({ id, credentials }) =>
    [id, Object.fromEntries(credentials.map(({ slot }) =>
      [slot, names.filter((name) => credentialEnvAllowed(id, name, slot) && process.env[name]?.trim()).slice(0, 20)]))]));
}

// Use the same validation and read pool as a saved account. A probe has its own
// temporary ID so it cannot inherit old values, or change a saved account's wait.
function checkProfile(profile, replacing = false) {
  if (!profile.credentials && !profile.credentialEnv) throw new Error('Invalid usage account configuration.');
  const adapter = adapterFor(profile.provider);
  // A pasted key has a new reference each time, so its keyed digest tells a repeated check from a new one.
  const pasted = accounts.secretsOf(profile);
  const probe = replacing && adapter.kind === 'key' && adapter.info.credentials.length > 1 ? new Map() : null;
  const key = pasted ? JSON.stringify([replacing, profile.provider, profile.scope, profile.cursorUserId, ...Object.entries(credentialsOf(profile))
    .map(([slot, name]) => [slot, pasted.has(name) ? createHmac('sha256', checkSalt).update(pasted.get(name)).digest('hex') : name])])
    : adapter.kind === 'key' ? adapter.sourceKey(profile)
    : JSON.stringify([profile.provider, profile.credentialEnv, profile.cursorUserId]);
  const now = Date.now();
  for (const [source, entry] of checks) if (entry.until <= now) checks.delete(source);
  if (checks.has(key)) return checks.get(key).answer;
  const entry = { until: Infinity };
  entry.answer = reader.read(profile, { localCredentials: false, probe }).then((result) => {
    const [account] = publicAccounts([result]);
    const gives = new Set(account.windows.length ? ['quota'] : []);
    for (const measure of measuresOf(account)) gives.add(measure.type);
    if (probe) {
      const credentials = credentialsOf(profile);
      const needsScope = (id) => result.parts?.find(({ callId }) => callId === id)?.missing?.some(({ reason }) => reason === 'needs_scope');
      const failed = adapter.calls.find(({ id, keySlot }) => pasted.has(credentials[keySlot]) && probe.get(id) !== true
        && !(replacing === 'copy' && needsScope(id)));
      if (failed) {
        const errors = needsScope(failed.id)
          ? [{ code: 'wrong_scope', kind: 'wrong_scope', message: 'The team ID is required to check the new team token.' }, ...account.errors]
          : account.errors.length ? account.errors : [{ code: 'key_unchecked', kind: 'bad_answer', message: 'The provider did not confirm the changed key.' }];
        return { state: 'unavailable', errors, gives: [] };
      }
    }
    return { state: account.state, errors: account.errors, gives: [...gives] };
  }).finally(() => {
    reader.forget(profile.id);
    entry.until = Date.now() + 60_000;
  });
  // A provider or a key store that did not answer is asked again as soon as the person tries again.
  entry.answer.then(({ errors }) => errors.some(({ kind }) => ['provider_down', 'timeout', 'missing_key'].includes(kind)), () => true)
    .then((again) => { if (again && checks.get(key) === entry) checks.delete(key); });
  checks.set(key, entry);
  return entry.answer;
}

// Claude status-line snapshots carry no identity. The host remembers which email each Claude
// account was signed in as; a snapshot observed before a sign-in change belongs to the previous
// account and is not shown under the new one.
const identitiesFile = resolve(dataRoot, 'claude-identities.json');
let identityQueue = Promise.resolve();
/** For an MCP session: the file's entries, `{}` when there is no file, or null when it cannot be read or is not an object. */
async function claudeIdentityRecord() {
  const read = await readStateFile(identitiesFile);
  return read.state === 'ok' ? read.value : read.state === 'missing' ? {} : null;
}

/**
 * Reads every account. `persist: false` (the `status` command) writes nothing: the default
 * Claude account is shown without being saved, and sign-in changes are tracked in memory only.
 * A long-lived reader that does not persist (`mcp`) passes `identitySession`, which keeps the
 * identity periods it observed across reads and decides, when each account is bound, which
 * snapshots show (see `claudeIdentityPeriod` in mcp.mjs).
 * @param {{ persist?: boolean, localCredentials?: boolean, independentIds?: Set<string>, cutoffs?: Record<string, { since?: number }>, spendDays?: Record<string, import('@subset.dev/usage-core').SpendDay[]>, identitySession?: ReturnType<typeof import('./mcp.mjs').identitySession> }} [options]
 */
async function status({ persist = true, identitySession, spendDays, independentIds, aliases, localCredentials = undefined, cutoffs = {} } = {}) {
  localCredentials ??= await canReadLocal();
  // A missing or failed Claude CLI must not hide the other accounts.
  let configured;
  if (persist) {
    if (localCredentials) await accounts.ensureDefaultClaude().catch(() => null);
    configured = await accounts.profiles();
  } else {
    const candidate = localCredentials && await accounts.defaultClaudeCandidate().catch(() => null);
    configured = await accounts.profiles();
    if (candidate && configured.length < maxAccounts && !configured.some((p) => p.id === candidate.id || p.claudeConfigDir === candidate.claudeConfigDir)) configured.push(candidate);
  }
  configured = configured.slice(0, maxAccounts);
  // A session reads the file as it binds each account, below.
  const recorded = localCredentials && !identitySession ? await readStateFile(identitiesFile) : null;
  const identities = recorded?.state === 'ok' ? recorded.value : {};
  // Only the entries this read changed are written back; others may have been updated concurrently.
  const changedIdentities = new Set();
  if (recorded?.state === 'unreadable' || recorded?.state === 'failed') {
    // It is unknown who the earlier snapshots belong to, so every account starts a new period.
    for (const profile of configured) if (profile.claudeConfigDir) {
      identities[profile.id] = { email: '', since: Date.now() };
      changedIdentities.add(profile.id);
    }
  }
  const boundToIdentity = async (profile, snapshot, auth, queriedAt) => {
    const email = auth?.email && await canReadLocal() ? auth.email.toLowerCase() : undefined;
    let since;
    let current = true;
    let unknown = false;
    if (!email) {
      const record = await claudeIdentityRecord();
      const saved = record && (Object.hasOwn(record, profile.id) ? record[profile.id]?.since : 0);
      since = Math.max(Number.isFinite(saved) ? saved : Date.now(), identitySession?.since(profile.id) ?? 0, cutoffs[profile.id]?.since ?? 0);
    } else if (identitySession) {
      // The file is read now, not at the start of the read, so a period the dashboard recorded
      // meanwhile applies; the session applies it and this answer in one synchronous step. A file
      // that cannot be read is unknown, not empty (null), so it never adopts earlier snapshots.
      const record = await claudeIdentityRecord();
      const stored = record && (Object.hasOwn(record, profile.id) ? record[profile.id] : undefined);
      ({ since, current, unknown } = identitySession.bind(profile.id, stored, { email, observedAt: queriedAt }));
    } else {
      const known = Object.hasOwn(identities, profile.id) ? identities[profile.id] : undefined;
      unknown = known !== undefined && !(known?.email && Number.isFinite(known.since));
      if (!known || known.email !== email || unknown) {
        // First sighting adopts existing snapshots; a change starts a new identity period.
        identities[profile.id] = { email, since: known !== undefined ? Date.now() : 0 };
        changedIdentities.add(profile.id);
      }
      ({ since } = identities[profile.id]);
    }
    if (!snapshot.observedAt || (current && Date.parse(snapshot.observedAt) >= since)) return snapshot;
    // An MCP session that could not use the recorded sign-ins when it first saw the account cannot tell whose earlier snapshot it is.
    const message = current && unknown
      ? 'The record of this Claude account\'s sign-ins (claude-identities.json) cannot be read or starts later than now, so it is unknown whose snapshot this is. Quota appears after the next response in a CLI session.'
      : 'This Claude account signed in as someone else since the last snapshot. Quota appears after the next response in a CLI session.';
    return { ...snapshot, observedAt: null, state: 'unavailable', windows: [], errors: [{ code: 'claude_identity_changed', message }] };
  };
  // Each tool's login store is read once per status read.
  const entries = memoizedStoredLogins();
  const isStoredLogin = (profile) => HARNESS_PROVIDERS.includes(profile.provider);
  const isHarnessLogin = (profile) => isStoredLogin(profile) && (profile.login === 'chatgpt' || profile.login === 'claude');
  // Cached live results are keyed by the stored login's identity hash (account, workspace, and
  // token), so replacing or signing out a login never shows the previous login's usage.
  const logins = new Map(await Promise.all(configured.filter(isStoredLogin).map(async (profile) =>
    [profile.id, localCredentials ? await reader.schedule(async () => await canReadLocal() ? storedLoginAccount(profile, entries) : null).catch(() => null) : null])));

  const context = {
    localCredentials, canReadLocal, entries, login: (id) => logins.get(id) ?? null,
    claudeAuth: claudeAuthEntry, bindClaudeIdentity: boundToIdentity,
  };
  const readInTime = ({ hidden, pinned, ...profile }) => reader.read(profile, context);

  // Join one login used in several tools. A retained observation must not hide a better source.
  const results = new Map();
  await Promise.all(configured.filter((profile) => !isHarnessLogin(profile)).map(async (profile) => { results.set(profile.id, await readInTime(profile)); }));
  // A login joins another's card only with a proven identity: for ChatGPT the email and the
  // ChatGPT workspace ID, both required; for Claude, which has no workspace, the email. Missing
  // identity data keeps cards separate, never merges them.
  const identityKey = (service, email, workspace) => {
    if (!email) return null;
    if (service === 'codex-chatgpt') return workspace ? `${service}|${email.toLowerCase()}|${workspace}` : null;
    return service === 'claude-code' ? `${service}|${email.toLowerCase()}` : null;
  };
  const owners = new Map();
  for (const [id, account] of results) {
    const key = identityKey(account.provider, account.email, account.workspaceId);
    if (key && !owners.has(key)) owners.set(key, id);
  }
  const groups = new Map();
  for (const profile of configured.filter(isHarnessLogin)) {
    const login = logins.get(profile.id);
    const key = identityKey(profile.login === 'chatgpt' ? 'codex-chatgpt' : 'claude-code', login?.email, login?.workspace) ?? `profile|${profile.id}`;
    if (!groups.has(key)) groups.set(key, { key, members: [] });
    groups.get(key).members.push(profile);
  }
  const merged = new Map();
  await Promise.all([...groups.values()].map(async (group) => {
    const { members } = group;
    let ownerId = owners.get(group.key);
    let rest = members;
    if (!ownerId) {
      ownerId = members[0].id;
      rest = members.slice(1);
      results.set(ownerId, await readInTime(members[0]));
    }
    let recovered = false;
    for (const profile of rest) {
      merged.set(profile.id, ownerId);
      const owner = results.get(ownerId);
      const chosen = recovered ? owner : await withFallback(owner, () => readInTime(profile), catalog[profile.provider].name);
      if (chosen !== owner) recovered = true;
      results.set(ownerId, chosen);
      const current = results.get(ownerId);
      if (profile.provider !== current.provider) results.set(ownerId, { ...current, alsoIn: [...new Set([...(current.alsoIn ?? []), profile.provider])] });
    }
  }));
  // After a read error that may pass, nothing is written: the file may hold everything still.
  if (persist && changedIdentities.size && recorded?.state !== 'failed') {
    // Atomic and serialized: a torn file would reset identities and re-attribute old snapshots.
    identityQueue = identityQueue.then(async () => {
      const current = await valueToReplace(identitiesFile) ?? {};
      // Switched off meanwhile: keep when the account changed, but not who it is now.
      const enabled = await canReadLocal();
      const updates = Object.fromEntries([...changedIdentities].filter((id) => enabled || identities[id].since)
        .map((id) => [id, enabled ? identities[id] : { email: current[id]?.email ?? '', since: identities[id].since }]));
      if (Object.keys(updates).length) await writeStateFile(identitiesFile, JSON.stringify({ ...current, ...updates }));
    }).catch((error) => logFailure('saving the Claude sign-in record', error));
    await identityQueue;
  }
  if (localCredentials && !await canReadLocal()) return status({ persist, identitySession, spendDays, independentIds, aliases, localCredentials: false, cutoffs: identities });
  const ownersOnly = configured.filter((profile) => !merged.has(profile.id));
  const readings = publicAccounts(ownersOnly.map((profile) => results.get(profile.id)), spendDays);
  const published = readings.map((account, index) => {
    const profile = ownersOnly[index];
    if (independentUsage(profile, account)) independentIds?.add(profile.id);
    // Present readers predate the request helper's echo check. Their only
    // provider-supplied free text with a configured key is the plan and email.
    const name = profile.credentialEnv;
    if (name && credentialEnvAllowed(profile.provider, name, 'key') && Object.hasOwn(process.env, name)) {
      const key = process.env[name]?.trim();
      if (key && account.plan?.includes(key)) account.plan = null;
      if (key && account.email?.includes(key)) account.email = null;
    }
    return { ...account, ...marksOf(profile) };
  });
  const byId = new Map(published.map((account) => [account.id, account]));
  for (const profile of configured) {
    const owner = byId.get(merged.get(profile.id));
    if (!owner || (!owner.hidden && !profile.hidden)) continue;
    // Keep the canonical read and its history under the original ID. This view of
    // the same reading makes a visible merged connection available to count.
    const { hidden, pinned, ...reading } = owner;
    published.push({ ...reading, id: profile.id, label: profile.label, provider: profile.provider,
      service: profile.login === 'chatgpt' ? 'codex-chatgpt' : 'claude-code', sameAs: owner.sameAs ?? owner.id, resetCredits: null, ...marksOf(profile) });
    aliases?.add(profile.id);
  }
  const current = createUsageStatus(published);
  return localCredentials ? current : { ...current, localSignInsOff: true };
}

function runStatusLine(command, input) {
  return new Promise((resolveExit) => {
    // The platform shell (sh, or cmd on Windows) runs the previous status line as the CLI would.
    const child = spawn(command, { shell: true, stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', () => resolveExit(1));
    child.on('close', (code) => resolveExit(code ?? 1));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const claudeSetup = (profile) => {
  const command = collectCommand(profile.id);
  const configDir = profile.claudeConfigDir;
  return {
    collectCommand: command,
    ...(configDir ? {
      claudeSettingsFile: resolve(configDir, 'settings.json'),
      claudeLaunchCommand: configDir === claudeBuiltInConfigDir() ? 'claude' : `CLAUDE_CONFIG_DIR=${shellQuote(configDir)} claude`,
    } : {}),
  };
};
// Installed status lines call a stable shim rather than this file, so moving, upgrading, or
// reinstalling the CLI never breaks them. `serve` rewrites the shim for the current install.
// One shim per configuration: a server started with another profiles file in the same data
// directory gets its own shim instead of redirecting this configuration's collectors.
const customProfiles = !!(process.env.SUBSET_USAGE_PROFILES_FILE || process.env.SUBSET_CODEX_PROFILES_FILE);
const collectorShim = resolve(dataRoot, 'bin', customProfiles
  ? `subset-usage-collect-${createHash('sha256').update(profilesFile).digest('hex').slice(0, 10)}` : 'subset-usage-collect');
const collectCommand = (id) => `${shellQuote(collectorShim)} --account ${shellQuote(id)}`;
async function writeCollectorShim() {
  const env = [
    ...(customProfiles ? [`SUBSET_USAGE_PROFILES_FILE=${shellQuote(profilesFile)}`] : []),
    ...(dataDirectory ? [`SUBSET_USAGE_DATA_DIR=${shellQuote(dataDirectory)}`] : []),
  ];
  const body = ['#!/bin/sh', '# Written by subset-usage serve. Collects usage for an installed CLI status line.',
    ...env.map((line) => `export ${line}`), `exec ${shellQuote(process.execPath)} ${shellQuote(fileURLToPath(import.meta.url))} collect "$@"`, ''].join('\n');
  await mkdir(dirname(collectorShim), { recursive: true, mode: 0o700 });
  const temporary = `${collectorShim}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, body, { mode: 0o700, flag: 'wx' });
    await chmod(temporary, 0o700);
    await rename(temporary, collectorShim);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
  // Collectors installed before the shim existed, or by an older install, are pointed at it.
  await accounts.migrateCollectors(collectCommand);
}

async function readJson(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('Expected a JSON request.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 8192) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Invalid JSON request.'); }
}

/** Up to version 0.4 the page could be on this name over http. The name stays refused; a bookmark on it gets this one page, the same for every request. */
function movedPage(response, port) {
  const now = `http://127.0.0.1:${port}`;
  response.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Subset Usage has moved</title><style>body{font:1rem/1.5 system-ui,sans-serif;max-width:28rem;margin:20vh auto 0;padding:0 1rem}h1{font-size:1.25rem}</style></head><body><h1>Subset Usage has a new address</h1><p>This address is from an older version. Open <a href="${now}">${now}</a> and change your bookmark.</p></body></html>`);
}

/** Answers that are only for a browser that is still allowed when they are ready: a removed one gets nothing more. */
const onlyWhile = new WeakMap();
function json(response, code, value) {
  if (onlyWhile.get(response)?.() === false) [code, value] = [401, { error: 'The dashboard has no session.', command: commandName }];
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.writeHead(code).end(JSON.stringify(value));
}

// The dashboard's names without a port, the best first; the next one is used only while another program holds those before.
const plainNames = ['usage', 'subset-usage'];
/** What the way into the dashboard says and calls itself. */
const access = { product: 'Subset Usage', cookie: 'subset_usage', sentence: 'It can then see your accounts and change them.' };

const notItself = 'This browser cannot remove itself.';
const publicErrors = new Set([
  needsInstall, notOurs, notItself, ...keyMessages,
  full, busy, collectorOffAfterFailedRemoval, localSignInsOff, 'The account was removed, but its history could not be cleared.',
  'Expected a JSON request.', 'Request is too large.', 'Invalid JSON request.',
  'Codex on this computer is not signed in with a ChatGPT account.', 'The dashboard already has 20 accounts.',
  'Enter an account name of at most 80 characters.', 'Finish or cancel the current sign-in first.',
  'Invalid account ID.', 'Account was not found.', 'Sign-in was not found.', 'No active sign-in was found.',
  'Could not start ChatGPT sign-in.', 'Could not read Codex profiles configuration.',
  'Invalid Codex profile configuration.', 'Duplicate Codex profile configuration.',
  'Codex profiles configuration must contain at most 20 profiles.',
  'Could not read usage profiles configuration.', 'Invalid usage profile configuration.',
  'Duplicate usage profile configuration.', 'Usage profiles configuration must contain at most 20 profiles.',
  'Unsupported usage provider.', 'Invalid usage account configuration.',
  'Enter the Claude Code config directory as an absolute or ~/ path.',
  'Another Claude Code account already uses this config directory.',
  'The default Claude Code config directory is not signed in.',
  'Could not read the CLI settings file.', 'The CLI settings file is too large to update safely.',
  'The CLI settings file is not valid JSON. Fix it or set up the collector manually.',
  'Set a Claude Code config directory for this account to install its collector automatically.',
  'The CLI settings directory was not found. Start the CLI once with this account, then try again.',
  'Could not back up the CLI settings file.',
  'Enter the Factory home as an absolute or ~/ path.', 'Invalid settings.',
  'Choose which stored login to read.', 'Invalid reset request.', 'Codex could not use a reset.',
  "Another account's collector uses this CLI's status line. Uninstall it from that account first.",
  'Use a variable name that includes the provider\'s name, such as CURSOR_TEAM_KEY.',
  'Could not restore the CLI status line for this account. Fix its settings.json, then remove the account again.',
]);

// The command name in the help and on a page without a session: `SUBSET_COMMAND` when the `subset` launcher set it to `subset <tool>` (such as
// `subset usage`), otherwise the bin name. Any other value is ignored, and nothing but text uses it.
const subsetCommand = process.env.SUBSET_COMMAND;
const commandName = typeof subsetCommand === 'string' && /^subset [a-z0-9-]+$/.test(subsetCommand) ? subsetCommand : 'subset-usage';
const usage = `Usage: ${commandName} [serve|status|mcp|collect] [options]

  serve                 Open the local usage dashboard (default)
    --port <number>     Port on 127.0.0.1 (default 4174, or the next free one)
    --no-open           Do not open a browser; print a one-time link that opens the dashboard
    --web-dir <path>    Serve the dashboard from another build (development)
  status                Print current usage as JSON
  mcp                   Run a read-only MCP server on stdin and stdout until stdin closes
  collect --account <id>
                        Save a quota snapshot from a CLI status line (used by installed collectors)
  --help, --version
`;
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const command = args[0] && !args[0].startsWith('-') ? args[0] : 'serve';
const packageVersion = async () => JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8').catch(() => '{}')).version ?? 'unknown';
if (flag('--help') || flag('-h')) {
  process.stdout.write(usage);
} else if (flag('--version') || flag('-v')) {
  process.stdout.write(`${await packageVersion()}\n`);
} else if (command === 'status') {
  try {
    const current = await status({ persist: false });
    await new Promise((resolveDrain) => process.stdout.write(`${JSON.stringify(current)}\n`, resolveDrain));
    // A read past its deadline would keep the process alive.
    process.exit(0);
  } catch { process.stderr.write('Could not read usage configuration.\n'); process.exitCode = 1; }
} else if (command === 'mcp') {
  if (args.length > 1) { process.stderr.write(usage); process.exit(2); }
  // Loaded only here, so the other commands (collect runs on every status-line update) skip the MCP code.
  const { dashboardHtmlFile, identitySession, serveStdio } = await import('./mcp.mjs');
  // Reads as `status` does, so it writes nothing, but keeps Claude sign-in changes for the session:
  // snapshots from before a change stay hidden, and those collected after it show.
  // An unreadable history file is an error here.
  const providers = await accounts.profiles().then((profiles) => profiles.map((profile) => profile.provider), () => null);
  const session = identitySession();
  await serveStdio({ version: await packageVersion(), readStatus: () => { keyStore.forget(); return status({ persist: false, identitySession: session }); },
    readHistories: async () => visibleHistories(...await Promise.all(histories.map((history) => history.stored()))),
    measureAccountIds: async () => (await accounts.profiles()).map(({ id }) => id), providers, dashboardHtml: dashboardHtmlFile(packageRoot) });
  // serveStdio ended every provider subprocess; a read still waiting on anything else would keep the
  // process alive after the host closed stdin or signalled, and nothing here waits to be written, so exit once stdout has drained.
  await new Promise((resolveDrain) => process.stdout.write('', resolveDrain));
  process.exit(0);
} else if (command === 'collect') {
  const id = args.length === 3 && args[1] === '--account' ? args[2] : null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) break;
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks);
  // An installed collector replaces the CLI's status line, so it runs the previous one with the same input.
  const chained = id ? await accounts.chainedStatusLine(id).catch(() => null) : null;
  const previous = chained ? runStatusLine(chained, input) : null;
  try {
    if (!id) throw new Error('Invalid collector arguments.');
    if (input.length > 65536) throw new Error('Snapshot is too large.');
    await accounts.captureSnapshot(id, JSON.parse(input.toString('utf8')), { env: process.env });
  } catch (error) {
    // Startup payloads arrive before quota exists; stay quiet while the previous status line renders.
    if (!previous) {
      process.stderr.write(/different Claude Code config directory/.test(error?.message ?? '')
        ? `${error.message} Check which settings.json contains this collector.\n`
        : 'Could not collect this account quota snapshot. Check the account ID and CLI payload.\n');
      process.exitCode = 1;
    }
  }
  if (previous) process.exitCode = await previous;
} else if (command === 'serve') {
  const requested = option('--port') ?? process.env.SUBSET_USAGE_PORT;
  let port = Number(requested ?? 4174);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { process.stderr.write('Invalid port.\n'); process.exit(2); }
  try { await readFile(resolve(web, 'index.html')); }
  catch { process.stderr.write(`The dashboard files were not found in ${web}. Build the web app first.\n`); process.exit(1); }
  const noOpen = flag('--no-open') || !!process.env.SUBSET_USAGE_NO_OPEN;
  const printLink = (link) => new Promise((resolvePrinted) => { process.stdout.write(`Open ${link}\n`, resolvePrinted); });
  // The browser's program gets a private page that forwards to the link, as others can read its arguments.
  // The link is printed when no browser is opened, and off the Mac always: a Linux browser in a sandbox
  // (snap, flatpak) starts but cannot read the page, and on Windows no page is written.
  const showDashboard = async (link) => {
    const mac = process.platform === 'darwin';
    if (noOpen || !mac) await printLink(link);
    if (noOpen) return;
    try {
      const page = await writeOpeningPage(dataRoot, link, web);
      const child = spawn(mac ? 'open' : 'xdg-open', [page], { stdio: 'ignore', detached: true });
      child.unref();
      await once(child, 'spawn');
    } catch {
      removeOpeningPages(dataRoot, link.split('#session=')[1]);
      process.stderr.write(`Could not open a browser. Run ${commandName} serve --no-open in another terminal for a link.\n`);
      if (mac) await printLink(link);
    }
  };
  const links = createLinks();
  const browsers = createBrowsers({ file: resolve(dataRoot, 'usage-browsers.json'), cookie: access.cookie });
  const requests = createRequests({ confirm: (asked) => confirmBrowser({ ...access, ...asked }) });
  const systems = { darwin: 'mac', win32: 'windows' };
  const system = systems[process.platform] ?? 'linux';
  const loginStart = createLoginStart({ programs: dirname(collectorShim), script: fileURLToPath(import.meta.url), settings: {
    ...(dataDirectory ? { SUBSET_USAGE_DATA_DIR: dataDirectory } : {}), ...(customProfiles ? { SUBSET_USAGE_PROFILES_FILE: profilesFile } : {}),
    ...(requested === undefined ? {} : { SUBSET_USAGE_PORT: String(requested) }),
    ...(web === resolve(packageRoot, 'web') ? {} : { SUBSET_USAGE_WEB_DIR: web }),
  } });
  const loginStartState = async () => {
    const state = await loginStart.state();
    return { ...state, offer: state.supported && !state.on && !state.reason && !await accounts.loginStartOffered() };
  };
  // Devroll's `settingsAccess` holds only for the moment of its answer, so it is not kept: whatever comes to rely on it
  // has to ask Devroll again right before. Until then no browser outlives the program.
  const mayLast = (https) => outlivesProgram({ https });
  /** Lets a browser in: its cookie goes to the browser, and its page key is returned for the page. */
  async function letIn(request, response, https) {
    const name = browserName(request.headers);
    const { cookie, key, lasting } = await browsers.add({ name, https, lasting: mayLast(https) });
    // 400 days is the longest that browsers keep a cookie.
    response.setHeader('Set-Cookie', `${cookieName(access.cookie, https, port)}=${cookie}; HttpOnly; ${https ? 'Secure; ' : ''}SameSite=Strict; Path=/${lasting ? '; Max-Age=34560000' : ''}`);
    return key;
  }
  // The link never has the plain name over http: browsers may look for a `.localhost` name on [::1] first, where
  // another user could listen on this port and read the code. With https, only Devroll's proxy has the certificate.
  let address;
  const openingUrl = () => `${address}/#session=${links.nonce()}`;
  // Two servers must not write the same files: the data directory, and the profiles and preferences.
  const details = { profilesFile, dataRoot, web };
  // Read once: an update replaces the files while this program goes on running.
  const version = await packageVersion();
  let claim;
  try {
    await safeAbove(dataRoot);
    for (const folder of [dataRoot, dirname(collectorShim)]) await ownFolder(folder);
    await ownSignIns(resolve(dataRoot, 'codex-accounts'));
    await removeForeignCollectors(dirname(collectorShim));
    claim = await claimServe({ dataDirectory: dataRoot, directories: [dirname(profilesFile)], details, version, openUrl: openingUrl });
  } catch (error) { process.stderr.write(`Could not start the dashboard: its data folder ${dataRoot} or ${dirname(profilesFile)} cannot be written (${error?.code ?? 'unknown'}).\n`); process.exit(1); }
  if (claim.running) {
    const { running } = claim;
    // Only a dashboard's own link is ever opened, whatever answered on the socket.
    const same = isOwnLink(running.openUrl, plainNames) && Object.keys(details).every((key) => running.details?.[key] === details[key]) && (requested === undefined || running.port === port);
    const name = `Subset usage is already running${running.url ? ` at ${running.url}` : ''}${running.pid ? ` (PID ${running.pid})` : ''}`;
    if (running.openUrl && running.version !== version) {
      const other = /^\d+\.\d+\.\d+[\w.-]{0,40}$/.test(running.version ?? '') ? `Subset Usage ${running.version}` : 'An older version of Subset Usage';
      process.stderr.write(`${other} is still running${running.url ? ` at ${running.url}` : ''}${running.pid ? ` (PID ${running.pid})` : ''}: stop it with Ctrl-C in its window, then run ${commandName} again to start ${version}.\n`);
      process.exit(1);
    }
    if (same) {
      process.stdout.write(`${name}.\n`);
      await showDashboard(running.openUrl);
      process.exit(0);
    }
    const hint = running.openUrl ? ' It was started with other options.' : ` If it is not running, delete ${running.lockFile}.`;
    process.stderr.write(`${name} and uses the same files. Stop it first, then start this one.${hint}\n`);
    process.exit(1);
  }
  // The pages of a server that was killed, and at the end those of this one.
  removeOpeningPages(dataRoot);
  process.once('exit', () => removeOpeningPages(dataRoot));
  await accounts.sweepSignIns().catch((error) => logFailure('removing abandoned sign-ins', error));
  // Not awaited: a key store that does not answer would hold the start.
  void accounts.sweepKeys().catch((error) => logFailure('removing unused keys', error));
  await loginStart.repair().catch((error) => logFailure('updating the start at login', error));
  await writeCollectorShim().catch(() => process.stderr.write('Could not write the collector shim; installed status lines may not collect.\n'));
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  // Which hosts are the dashboard's; there from the moment that the port is known.
  let hosts;
  const server = createServer(async (request, response) => {
    const host = request.headers.host;
    const ownOrigin = hosts?.originOf(host);
    if (!ownOrigin) {
      if (request.method === 'GET' && host === `subset-usage.localhost:${port}` && !request.url?.startsWith('/api/')) movedPage(response, port);
      else response.writeHead(403).end();
      return;
    }
    if (removesWorker(request, response)) return;
    const origin = request.headers.origin;
    if (origin && origin !== ownOrigin) { response.writeHead(403).end(); return; }
    const { pathname: path, searchParams } = new URL(request.url ?? '/', `http://${host}`);
    // API calls need the dashboard's own header, which a cross-site page cannot send without a
    // CORS preflight this server never approves; browsers that report the request site are checked too.
    if (path.startsWith('/api/') && (request.headers['x-subset-request'] !== '1' || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site']))) {
      response.writeHead(403).end(); return;
    }
    const https = ownOrigin.startsWith('https:');
    const signedIn = () => browsers.accepts(request.headers.cookie, request.headers['x-subset-session'], { https, port, name: browserName(request.headers) });
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // Another local page may frame only the embedded view, which has no controls and calls no API.
    const embedded = (path === '/' || path === '/index.html') && searchParams.get('embedded') === '1';
    response.setHeader('Content-Security-Policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'${embedded ? ' http://127.0.0.1:* http://localhost:*' : ''}`);
    try {
      if (path === '/api/session' && request.method === 'POST') {
        if (origin !== ownOrigin) { response.writeHead(403).end(); return; }
        const nonce = (await readJson(request))?.nonce;
        if (!links.use(nonce)) { json(response, 401, { error: 'This link was already used.' }); return; }
        removeOpeningPages(dataRoot, nonce);
        // A browser that is allowed already stays the one it is.
        json(response, 200, { session: signedIn() ? request.headers['x-subset-session'] : await letIn(request, response, https) }); return;
      }
      if (path === '/api/access' && request.method === 'GET') {
        json(response, 200, { browser: browserName(request.headers), command: commandName, platform: system, version }); return;
      }
      const askMatch = path.match(/^\/api\/browser-request(?:\/([\da-f-]{36})(\/show)?)?$/);
      if (askMatch) {
        if (request.method !== 'GET' && origin !== ownOrigin) { response.writeHead(403).end(); return; }
        const [, id, again] = askMatch;
        const sent = request.headers['x-subset-browser-request'];
        if (!id) {
          if (request.method !== 'POST') { response.writeHead(405).end(); return; }
          await readJson(request);
          const asked = requests.open({ name: browserName(request.headers) });
          json(response, asked.id ? 201 : asked.state === 'full' ? 409 : 429, asked); return;
        }
        if (request.method === 'DELETE' && !again) { json(response, requests.cancel(id, sent) ? 200 : 404, {}); return; }
        if (request.method !== (again ? 'POST' : 'GET')) { response.writeHead(405).end(); return; }
        const answer = again ? requests.show(id, sent) : requests.answer(id, sent);
        if (!answer) { json(response, 404, { error: 'The request was not found.' }); return; }
        json(response, 200, !again && answer.state === 'yes' ? { state: 'yes', session: await letIn(request, response, https) } : answer); return;
      }
      const browser = path.startsWith('/api/') ? signedIn() : null;
      if (path.startsWith('/api/') && !browser) { json(response, 401, { error: 'The dashboard has no session.', command: commandName }); return; }
      if (browser) onlyWhile.set(response, () => !!signedIn());
      // A browser can be removed while its request is still arriving or waits for a provider: then nothing is changed any more.
      const stillIn = () => { if (!signedIn()) throw new Error('The browser was removed.'); };
      const readBody = async () => { const value = await readJson(request); stillIn(); return value; };
      if (path === '/api/status' && request.method === 'GET') {
        if (!searchParams.has('quiet')) keyStore.forget();
        json(response, 200, await recordedStatus()); return;
      }
      if (path === '/api/stored-logins' && request.method === 'GET') {
        // Names of the logins the tools hold, never their values, and nothing while local sign-ins are off.
        const localCredentials = await canReadLocal();
        const pairs = await Promise.all(HARNESS_PROVIDERS.map(async (tool) =>
          [tool, localCredentials ? await reader.schedule(async () => await canReadLocal() ? listStoredLogins(tool) : []) : []]));
        json(response, 200, Object.fromEntries(await canReadLocal() ? pairs : pairs.map(([tool]) => [tool, []]))); return;
      }
      if (path === '/api/preferences' && request.method === 'GET') { json(response, 200, await accounts.usagePreferences()); return; }
      if (path === '/api/history' && request.method === 'GET') { json(response, 200, await quotaHistory.load()); return; }
      if (path === '/api/measure-history' && request.method === 'GET') { json(response, 200, await measureHistory.load()); return; }
      if (path === '/api/key-store' && request.method === 'GET') { json(response, 200, { ...await accounts.keyStoreState(), platform: system }); return; }
      if (path === '/api/browsers' && request.method === 'GET') {
        json(response, 200, { browsers: browsers.list().map((item) => ({ ...item, current: item.id === browser })), lasting: mayLast(https), update: false }); return;
      }
      if (path === '/api/login-start' && request.method === 'GET') { json(response, 200, await loginStartState()); return; }
      if (path === '/api/variables' && request.method === 'GET') { json(response, 200, variables()); return; }
      if (path === '/api/profiles' && request.method === 'GET') {
        await accounts.ensureDefaultClaude().catch(() => null);
        const profiles = await Promise.all((await accounts.list({ setup: true })).map(async (profile) => {
          if (profile.factoryHome) {
            return { ...profile, factoryLaunchCommand: profile.factoryHome === homedir() ? 'droid' : `FACTORY_HOME_OVERRIDE=${shellQuote(profile.factoryHome)} droid` };
          }
          const collector = adapterFor(profile.provider)?.collector;
          if (!collector) return profile;
          const command = collectCommand(profile.id);
          return { ...profile, ...(collector === 'config' ? claudeSetup(profile) : { collectCommand: command }),
            collector: await accounts.collectorStatus(profile, command) };
        }));
        json(response, 200, { profiles }); return;
      }
      if (path.startsWith('/api/')) {
        if (request.method !== 'GET' && origin !== ownOrigin) { response.writeHead(403).end(); return; }
        if (path === '/api/profiles' && request.method === 'POST') {
          const body = await readBody();
          json(response, 201, await accounts.addProvider(body, stillIn)); return;
        }
        if (path === '/api/profiles/check' && request.method === 'POST') {
          json(response, 200, await checkProfile(accounts.candidateFor(await readBody()))); return;
        }
        if (path === '/api/teams' && request.method === 'POST') { json(response, 200, { teams: await teamsOf(await readBody()) }); return; }
        const keysMatch = path.match(/^\/api\/profiles\/([a-zA-Z0-9_-]{1,64})\/keys$/);
        if (keysMatch && request.method === 'PUT') {
          const { unchecked, ...input } = await readBody() ?? {};
          const candidate = await accounts.keysCandidate(keysMatch[1], input);
          const check = unchecked === true ? null : await checkProfile(candidate, input.fromVariables === true ? 'copy' : 'replace');
          // The old key goes on working until the provider took the new one and it is saved.
          const saved = !check || accepted(check);
          if (saved) stillIn();
          if (saved) try { await accounts.saveKeys(keysMatch[1], candidate, stillIn); } finally { reader.forget(keysMatch[1]); }
          json(response, 200, { saved, check }); return;
        }
        if (keysMatch && request.method === 'DELETE') {
          if ((await readBody())?.confirmation !== keysMatch[1]) throw new Error('Invalid account ID.');
          try { await accounts.removeKeys(keysMatch[1], stillIn); } finally { reader.forget(keysMatch[1]); }
          json(response, 200, { removed: true }); return;
        }
        const browserMatch = path.match(/^\/api\/browsers(?:\/([\da-f-]{36}))?$/);
        if (browserMatch && request.method === 'DELETE') {
          const [, id] = browserMatch;
          if (!id && (await readBody())?.confirmation !== 'others') throw new Error('Invalid settings.');
          if (id === browser) throw new Error(notItself);
          // They are out at once. A key that is being stored right now comes before the removal, so the answer waits for it.
          json(response, 200, { removed: await browsers.remove(id ? [id] : browsers.list().map((item) => item.id).filter((item) => item !== browser), accounts.settled) }); return;
        }
        if (path === '/api/browsers/restore' && request.method === 'POST') {
          const ids = (await readBody())?.ids;
          if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new Error('Invalid settings.');
          json(response, 200, { restored: await browsers.restore(ids) }); return;
        }
        if (path === '/api/login-start' && request.method === 'PUT') {
          const { on, offerAnswered } = await readBody() ?? {};
          if (on !== undefined ? typeof on !== 'boolean' : offerAnswered !== true) throw new Error('Invalid settings.');
          if (on !== undefined) await loginStart[on ? 'enable' : 'disable'](stillIn);
          await accounts.endLoginStartOffer(stillIn);
          json(response, 200, await loginStartState()); return;
        }
        if (path === '/api/profiles/current' && request.method === 'POST') { json(response, 201, await accounts.addCurrent(stillIn)); return; }
        if (path === '/api/profiles/claude-default' && request.method === 'POST') { json(response, 201, await accounts.ensureDefaultClaude({ force: true, still: stillIn })); return; }
        if (path === '/api/preferences' && request.method === 'PUT') { json(response, 200, await accounts.setUsagePreferences(await readBody(), stillIn)); return; }
        if (path === '/api/history' && request.method === 'DELETE') {
          // Both histories wait for their turn, so that either both are cleared or none.
          const allowed = Promise.all(histories.map((history) => history.settled())).then(() => { stillIn(); recording.clear(); });
          await Promise.all(histories.map((history) => history.clear(allowed)));
          json(response, 200, { cleared: true }); return;
        }
        const resetMatch = path.match(/^\/api\/profiles\/([a-zA-Z0-9_-]{1,64})\/reset$/);
        if (resetMatch && request.method === 'POST') {
          const body = await readBody();
          if (typeof body?.idempotencyKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.idempotencyKey)) throw new Error('Invalid reset request.');
          const profile = (await accounts.profiles()).find((item) => item.id === resetMatch[1] && adapterFor(item.provider)?.reset);
          if (!profile) throw new Error('Account was not found.');
          await requireLocal(profile);
          try { json(response, 200, { outcome: await withConsent(async () => { await requireLocal(profile); stillIn(); }, () => adapterFor(profile.provider).reset(profile, { idempotencyKey: body.idempotencyKey })) }); }
          catch { await requireLocal(profile); throw new Error('Codex could not use a reset.'); }
          // The windows changed, also when the answer to the reset was lost.
          finally { reader.forget(profile.id); }
          return;
        }
        const collectorMatch = path.match(/^\/api\/profiles\/([a-zA-Z0-9_-]{1,64})\/collector$/);
        if (collectorMatch && request.method === 'POST') { json(response, 200, await accounts.installCollector(collectorMatch[1], collectCommand(collectorMatch[1]), stillIn)); return; }
        if (collectorMatch && request.method === 'DELETE') { json(response, 200, await accounts.uninstallCollector(collectorMatch[1], stillIn)); return; }
        const profileMatch = path.match(/^\/api\/profiles\/([a-zA-Z0-9_-]{1,64})$/);
        if (profileMatch && request.method === 'PATCH') {
          json(response, 200, await accounts.patchProfile(profileMatch[1], await readBody(), stillIn)); return;
        }
        if (profileMatch && request.method === 'DELETE') {
          const body = await readBody();
          if (body?.confirmation !== profileMatch[1]) throw new Error('Invalid account ID.');
          let keyLeft;
          const removed = await accounts.removeProfile(profileMatch[1], stillIn).catch((error) => {
            // The account is gone all the same, and so must be its history.
            if (error?.message !== accountKeyLeft) throw error;
            keyLeft = error;
            return { id: profileMatch[1] };
          });
          reader.forget(profileMatch[1]);
          for (const removedIds of recording) removedIds.add(removed.id);
          try { await Promise.all(histories.map((history) => history.remove(removed.id))); }
          catch (cause) { throw new Error('The account was removed, but its history could not be cleared.', { cause }); }
          if (keyLeft) throw keyLeft;
          json(response, 200, removed); return;
        }
        if (path === '/api/connections' && request.method === 'POST') {
          const body = await readBody();
          json(response, 201, await accounts.startLogin(body?.label, stillIn)); return;
        }
        if (path === '/api/connections/active' && request.method === 'GET') { json(response, 200, { connection: accounts.activeConnection() }); return; }
        const connectionMatch = path.match(/^\/api\/connections\/([a-zA-Z0-9_-]{1,64})$/);
        if (connectionMatch && request.method === 'GET') { json(response, 200, accounts.connection(connectionMatch[1])); return; }
        const cancelMatch = path.match(/^\/api\/connections\/([a-zA-Z0-9_-]{1,64})\/cancel$/);
        if (cancelMatch && request.method === 'POST') { json(response, 200, await accounts.cancelLogin(cancelMatch[1])); return; }
        response.writeHead(404).end(); return;
      }
      if (request.method !== 'GET') { response.writeHead(405).end(); return; }
    } catch (error) {
      if (onlyWhile.get(response)?.() === false) { json(response, 401); return; }
      const known = publicErrors.has(error?.message);
      // A known message without an underlying error is about the request; anything else failed here.
      const fault = !known || !!error?.cause;
      if (fault) logFailure(`${request.method} ${path}`, error);
      const code = known && typeof error.code === 'string' && /^key_(?:store_|left$)/.test(error.code) ? { code: error.code } : {};
      json(response, fault ? 500 : 400, { error: known ? error.message : 'Could not update usage accounts. Check the connection configuration.', ...code });
      return;
    }
    const target = resolve(web, `.${path === '/' ? '/index.html' : path}`);
    if (target !== web && !target.startsWith(web + sep)) { response.writeHead(404).end(); return; }
    try {
      // The real paths decide, so that no link and no other spelling leads to a file of the data folder.
      const [file, data, root] = await Promise.all([target, dataRoot, web].map((path) => realpath(path)));
      const inside = (path, folder) => path.startsWith(folder + sep);
      if (inside(file, data) && !(inside(file, root) && inside(root, data))) { response.writeHead(404).end(); return; }
      const body = await readFile(file); response.setHeader('Content-Type', mime[extname(target)] ?? 'application/octet-stream'); response.writeHead(200).end(body);
    }
    catch { response.writeHead(404).end(); }
  });
  // An explicit port must be free; the default moves to the next free port.
  for (let attempt = 0; ; attempt++) {
    const error = await new Promise((resolveListen) => {
      server.once('error', resolveListen);
      server.listen(port, '127.0.0.1', () => { server.off('error', resolveListen); resolveListen(null); });
    });
    if (!error) break;
    if (error.code !== 'EADDRINUSE' || requested !== undefined || attempt >= 20) {
      process.stderr.write(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another with --port.\n` : 'Could not start the dashboard server.\n');
      process.exit(1);
    }
    port++;
  }
  hosts = createHosts(port);
  address = `http://127.0.0.1:${port}`;
  // Devroll may ask its one-time question or wait for its proxy, so stopping has to work from here on.
  const stop = new AbortController();
  const named = attachFirstName({ names: plainNames, port, signal: stop.signal, interactive: process.stdout.isTTY === true, load: () => import('@devroll/dev/proxy/attach') });
  const settled = named.then(async (name) => {
    // Without the https name nobody who was allowed on it can come in.
    if (name.url.startsWith('https:')) await browsers.settle(mayLast(true));
  }).catch((error) => logFailure('reading the allowed browsers', error));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    if (stop.signal.aborted) process.exit(1);
    stop.abort();
    requests.close();
    // Browser keep-alive connections would otherwise hold the process open after Ctrl-C.
    server.close();
    server.closeAllConnections();
    // Devroll may first have to finish starting its proxy (10 s) before it can release the name.
    setTimeout(() => process.exit(1), 20_000).unref();
    void Promise.allSettled([accounts.close(), named.then((name) => name.release()), browsers.close()]).then(([, released]) => {
      if (released.status === 'rejected') process.stderr.write('Could not release the name of the dashboard; Devroll frees it when it is next used.\n');
      process.exit(released.status === 'rejected' ? 1 : 0);
    });
  });
  // A second `serve` gets an answer already while Devroll is asked.
  await claim.ready(address, port).catch((error) => logFailure('recording the dashboard address', error));
  const { url, urls, reason } = await named;
  await settled;
  // Only the name that this run got, and only now: Devroll asks the dashboard on it before it answers, and any answer,
  // also this server's refusal, tells it that the way works. On Devroll's own port a browser sends the port as well.
  for (const item of urls) if (item.startsWith('https:')) hosts.add(item);
  // Over http the name is not shown either: whoever listens on [::1] could answer there with a page of their own.
  if (url.startsWith('https:')) address = url;
  if (!stop.signal.aborted) {
    await claim.ready(address, port).catch((error) => logFailure('recording the dashboard address', error));
    process.stdout.write(`Subset usage listening on ${address}\n${reason ? `${reason}\n` : ''}Press Ctrl-C to stop.\n`);
    await showDashboard(openingUrl());
  }
} else {
  process.stderr.write(usage);
  process.exitCode = 2;
}
