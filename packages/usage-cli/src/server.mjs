import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUsageStatus } from '@subset.dev/usage-core';
import { readCodexProfile } from '@subset.dev/usage-core/codex';
import { readSnapshotProfile } from '@subset.dev/usage-core/snapshots';
import { readCursorProfile } from '@subset.dev/usage-core/cursor';
import { claudeBuiltInConfigDir, readClaudeAuthStatus, withClaudeAuth } from '@subset.dev/usage-core/claude';
import { readClaudeOAuthUsage } from '@subset.dev/usage-core/claude-oauth';
import { readAntigravityEmail } from '@subset.dev/usage-core/local-auth';
import { readFactoryProfile } from '@subset.dev/usage-core/factory';
import { readAmpProfile } from '@subset.dev/usage-core/amp';
import { readCursorLocalProfile } from '@subset.dev/usage-core/cursor-local';
import { readDevinProfile } from '@subset.dev/usage-core/devin';
import { listStoredLogins, memoizedStoredLogins, readStoredLoginProfile, storedLoginAccount } from '@subset.dev/usage-core/stored-logins';
import { consumeCodexResetCredit } from '@subset.dev/usage-core/codex';
import { emptyUsageHistory, isUsageHistory, recordUsageHistory, removeHistoryAccount } from '@subset.dev/usage-core/history';
import { createAccounts } from './accounts.mjs';
import { claimServe } from './instance.mjs';
import { createThrottle, withDeadline } from './reads.mjs';
import { removeOpeningPages, writeOpeningPage } from './opening-page.mjs';
import { ownFolder, ownSignIns, removeForeignCollectors, safeAbove } from './own-folder.mjs';
import { createSession } from './session.mjs';
import { readStateFile, setAsidePrefix, valueToReplace, writeStateFile } from './state-files.mjs';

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
/** The directory's sign-in answer, with `at`, when its query started. */
function claudeAuthEntry(configDir) {
  const entry = authCache.get(configDir);
  if (entry && Date.now() - entry.at < 60_000) return entry;
  const value = readClaudeAuthStatus(configDir);
  const fresh = { at: Date.now(), value };
  authCache.set(configDir, fresh);
  value.catch(() => authCache.delete(configDir));
  return fresh;
}
const claudeAuth = (configDir) => claudeAuthEntry(configDir).value;
const accounts = createAccounts({ profilesFile, readClaudeAuth: claudeAuth, ...(dataDirectory ? {
  managedRoot: resolve(dataDirectory, 'codex-accounts'),
  snapshotRoot: resolve(dataDirectory, 'usage-snapshots'),
} : {}) });

const dataRoot = dataDirectory ?? resolve(homedir(), '.local/share/subset');
// Usage history holds only observation times and percentages for trend charts.
const historyFile = resolve(dataRoot, 'usage-history.json');
let historyQueue = Promise.resolve();
const logFailure = (what, error) => process.stderr.write(`subset-usage: ${what} failed (${error?.code ?? error?.cause?.code ?? error?.cause?.name ?? error?.name ?? 'unknown'})\n`);
/** The stored history; no file is an empty history, and an unreadable or invalid file is an error. */
async function readStoredHistory() {
  const read = await readStateFile(historyFile, isUsageHistory);
  if (read.state === 'ok') return read.value;
  if (read.state === 'missing') return emptyUsageHistory();
  throw read.error;
}
// The dashboard shows an empty history when the file cannot be read; the next write keeps that file aside.
const loadHistory = () => readStoredHistory().catch(() => emptyUsageHistory());
function recordHistory(current) { return updateHistory((history) => recordUsageHistory(history, current)); }
function updateHistory(change) {
  historyQueue = historyQueue.then(async () => {
    const history = await valueToReplace(historyFile, isUsageHistory) ?? emptyUsageHistory();
    await writeStateFile(historyFile, JSON.stringify(change(history)));
  }).catch((error) => logFailure('saving the usage history', error));
  return historyQueue;
}
/** Deletes the history, with any unreadable copies kept aside. */
function clearHistory() {
  const clearing = historyQueue.then(async () => {
    const names = await readdir(dirname(historyFile)).catch(() => []);
    for (const name of names) if (name.startsWith(basename(setAsidePrefix(historyFile)))) await rm(resolve(dirname(historyFile), name), { force: true });
    await rm(historyFile, { force: true });
  });
  historyQueue = clearing.catch(() => {});
  return clearing;
}

const throttled = createThrottle();
const codexKey = (profile) => `codex:${profile.id}:${profile.codexHome}`;
// No account may hold up the others for longer. A Claude read stops waiting for its live part (which
// can show several keychain prompts) earlier, so its collected snapshot still shows.
const ACCOUNT_DEADLINE_MS = 90_000;
const CLAUDE_LIVE_DEADLINE_MS = 75_000;
const timedOut = { code: 'read_timed_out', message: 'Reading this account took too long. The next refresh shows it if the read has finished.' };
// Readers attach retryAfterMs for the throttle and workspaceId for login matching; neither is sent.
const publicAccount = ({ retryAfterMs: _retry, workspaceId: _workspace, ...account }) => account;
const needsLocalSignIns = (profile, tool) => ({
  id: profile.id, label: profile.label, provider: profile.provider, source: `${tool} sign-in`, plan: null, observedAt: null, state: 'unauthorized', windows: [], resetCredits: null,
  errors: [{ code: 'local_sign_ins_off', message: `Turn on local sign-ins in Settings to read ${tool}'s stored login.` }],
});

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
 * @param {{ persist?: boolean, identitySession?: ReturnType<typeof import('./mcp.mjs').identitySession> }} [options]
 */
async function status({ persist = true, identitySession } = {}) {
  // A missing or failed Claude CLI must not hide the other accounts.
  let configured;
  if (persist) {
    await accounts.ensureDefaultClaude().catch(() => null);
    configured = await accounts.profiles();
  } else {
    const candidate = await accounts.defaultClaudeCandidate().catch(() => null);
    configured = [...await accounts.profiles(), ...(candidate ? [candidate] : [])];
  }
  // A session reads the file as it binds each account, below.
  const recorded = identitySession ? null : await readStateFile(identitiesFile);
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
    const email = auth?.email?.toLowerCase();
    if (!email) return snapshot;
    let since;
    let current = true;
    let unknown = false;
    if (identitySession) {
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
  const { localCredentials } = await accounts.usagePreferences();
  // Each tool's login store is read once per status read.
  const entries = memoizedStoredLogins();
  const harnessNames = { pi: 'Pi', opencode: 'OpenCode', omp: 'omp', hermes: 'Hermes' };
  const isStoredLogin = (profile) => Object.hasOwn(harnessNames, profile.provider);
  const isHarnessLogin = (profile) => isStoredLogin(profile) && (profile.login === 'chatgpt' || profile.login === 'claude');
  // Cached live results are keyed by the stored login's identity hash (account, workspace, and
  // token), so replacing or signing out a login never shows the previous login's usage.
  const logins = new Map(await Promise.all(configured.filter(isStoredLogin).map(async (profile) =>
    [profile.id, localCredentials ? await storedLoginAccount(profile, entries).catch(() => null) : null])));

  const readOne = async (profile) => {
    if (profile.provider === 'cursor') return { ...publicAccount(await throttled(`cursor:${profile.id}:${profile.credentialEnv}:${profile.cursorUserId}`, 60_000, () => readCursorProfile(profile))), label: profile.label };
    if (profile.provider === 'factory-droid') return publicAccount(await throttled(`factory:${profile.id}:${localCredentials}`, 60_000, () => readFactoryProfile(profile, { localCredentials })));
    if (profile.provider === 'cursor-local') {
      if (!localCredentials) return needsLocalSignIns(profile, 'Cursor');
      return publicAccount(await throttled(`cursor-local:${profile.id}`, 120_000, () => readCursorLocalProfile(profile)));
    }
    if (profile.provider === 'amp') return publicAccount(await throttled(`amp:${profile.id}`, 60_000, () => readAmpProfile(profile)));
    if (profile.provider === 'devin') return publicAccount(await throttled(`devin:${profile.id}:${localCredentials}`, 60_000, () => readDevinProfile(profile, { localCredentials })));
    if (isStoredLogin(profile)) {
      if (!localCredentials) return needsLocalSignIns(profile, harnessNames[profile.provider]);
      return publicAccount(await throttled(`${profile.provider}:${profile.id}:${logins.get(profile.id)?.identity ?? 'none'}`, 120_000, () => readStoredLoginProfile(profile, { entries })));
    }
    if (profile.provider === 'claude-code' && profile.claudeConfigDir) {
      // `claude auth status` runs first so Claude Code can refresh its own token before a live read.
      const { value, at } = claudeAuthEntry(profile.claudeConfigDir);
      const auth = await value;
      const snapshot = await boundToIdentity(profile, await readSnapshotProfile(profile), auth, at);
      // The sign-in wrapper rewrites a missing snapshot's message; keep the identity-change reason.
      const identityError = snapshot.errors.find((error) => error.code === 'claude_identity_changed');
      const authed = withClaudeAuth(snapshot, auth);
      const fallback = identityError && auth?.loggedIn ? { ...authed, errors: [identityError] } : authed;
      if (!localCredentials || auth?.loggedIn === false) return fallback;
      const live = await withDeadline(throttled(`claude:${profile.id}:${auth?.email ?? ''}`, 300_000, async () => {
        const result = await readClaudeOAuthUsage(profile, { isDefault: profile.claudeConfigDir === claudeBuiltInConfigDir() });
        if (result.kind === 'ok') return result.account;
        if (result.kind === 'no-credential') return { noCredential: true, errors: [] };
        return { liveError: result, errors: [{ code: result.code, message: result.message }], retryAfterMs: result.retryAfterMs };
      }), CLAUDE_LIVE_DEADLINE_MS, () => ({ liveError: { ...timedOut, state: 'unavailable' } }));
      // A live read without windows does not replace collected snapshot windows.
      if (live.observedAt && (live.windows.length || !snapshot.windows.length)) return withClaudeAuth({ ...live, plan: live.plan ?? snapshot.plan }, auth);
      if (live.observedAt || live.noCredential) return fallback;
      const failure = live.liveError;
      // Keep any collected snapshot, and say why the live read failed.
      return { ...fallback, state: fallback.windows.length ? fallback.state : failure.state,
        errors: [{ code: failure.code, message: failure.message }, ...fallback.errors.filter((error) => error.code !== 'claude_awaiting_snapshot')] };
    }
    if (profile.provider === 'antigravity') {
      // The status line carries no identity; with local sign-ins on, show the CLI's signed-in email.
      const account = await readSnapshotProfile(profile);
      const email = localCredentials ? await readAntigravityEmail() : null;
      return email ? { ...account, email } : account;
    }
    if (profile.provider === 'claude-code') return readSnapshotProfile(profile);
    // Each read starts a codex app-server. The workspace ID stays for login matching, below.
    return { ...await throttled(codexKey(profile), 30_000, () => readCodexProfile(profile)), label: profile.label };
  };
  const readInTime = (profile) => withDeadline(readOne(profile), ACCOUNT_DEADLINE_MS, () => ({
    id: profile.id, label: profile.label, provider: profile.provider, source: 'Not read', plan: null, observedAt: null, state: 'unavailable', windows: [], resetCredits: null, errors: [timedOut],
  }));

  // One account signed in to several harnesses gets one card when its identity is proven: the
  // direct ChatGPT or Claude account (or the first harness) is read, and the others are listed in `alsoIn`. Another
  // harness is read only as a fallback when the main read has no usage, and never over an
  // explicit access denial.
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
  const merged = new Set();
  const usable = (account) => account.windows.length > 0 && ['ok', 'partial'].includes(account.state);
  await Promise.all([...groups.values()].map(async (group) => {
    const { members } = group;
    let ownerId = owners.get(group.key);
    let rest = members;
    if (!ownerId) {
      ownerId = members[0].id;
      rest = members.slice(1);
      results.set(ownerId, await readInTime(members[0]));
    }
    for (const profile of rest) {
      merged.add(profile.id);
      const owner = results.get(ownerId);
      if (!usable(owner) && owner.state !== 'blocked') {
        const fallback = await readInTime(profile);
        if (fallback.windows.length) {
          // The main read's errors stay visible next to the fallback values.
          results.set(ownerId, { ...owner, windows: fallback.windows, state: fallback.state, observedAt: fallback.observedAt, plan: owner.plan ?? fallback.plan,
            source: `${owner.source}, read through ${harnessNames[profile.provider]}`, errors: owner.errors });
        }
      }
      const current = results.get(ownerId);
      if (profile.provider !== current.provider) results.set(ownerId, { ...current, alsoIn: [...new Set([...(current.alsoIn ?? []), profile.provider])] });
    }
  }));
  // After a read error that may pass, nothing is written: the file may hold everything still.
  if (persist && changedIdentities.size && recorded?.state !== 'failed') {
    // Atomic and serialized: a torn file would reset identities and re-attribute old snapshots.
    identityQueue = identityQueue.then(async () => {
      const current = await valueToReplace(identitiesFile) ?? {};
      const updates = Object.fromEntries([...changedIdentities].map((id) => [id, identities[id]]));
      await writeStateFile(identitiesFile, JSON.stringify({ ...current, ...updates }));
    }).catch((error) => logFailure('saving the Claude sign-in record', error));
    await identityQueue;
  }
  return createUsageStatus(configured.filter((profile) => !merged.has(profile.id)).map((profile) => publicAccount(results.get(profile.id))));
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

function json(response, code, value) {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.writeHead(code).end(JSON.stringify(value));
}

/**
 * Asks DevFn for https://subset-usage.localhost in front of the dashboard's port. DevFn returns the address to use and,
 * when it has a port, why. Without DevFn (this file copied out of its package) or when it fails, the address is the
 * dashboard's own. DevFn asks its one-time setup question only in a terminal, and that answer may take its time;
 * everything else may not, because DevFn waits minutes for a lock another of its commands holds.
 */
async function attachPlainName(port, signal) {
  const own = (reason) => ({ url: `http://127.0.0.1:${port}`, reason: `https://subset-usage.localhost is not available: ${reason}` });
  try {
    // Browsers leave port 80 out of Host, so the name with it would look like the name without a port.
    if (port === 80) throw new Error('it cannot be used together with port 80');
    const { attach, ensurePlainNames } = await import('@devfn/proxy/attach');
    const interactive = process.stdout.isTTY === true;
    const setup = ensurePlainNames({ app: 'subset-usage', interactive, signal });
    if (interactive) await setup;
    const limit = AbortSignal.timeout(20_000);
    const attaching = setup.then((plainNames) => attach({ name: 'subset-usage', port, plainNames, signal: AbortSignal.any([signal, limit]) }));
    const late = new Promise((resolveLate) => limit.addEventListener('abort', () => resolveLate({
      ...own('DevFn did not answer within 20 seconds'), release: () => attaching.then((name) => name.release(), () => {}),
    })));
    return await Promise.race([attaching, late]);
  } catch (error) {
    return own(String(error?.message ?? error).split('\n')[0]);
  }
}

const publicErrors = new Set([
  'Expected a JSON request.', 'Request is too large.', 'Invalid JSON request.',
  'The current Codex home is not signed in with a ChatGPT account.', 'The dashboard already has 20 accounts.',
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

// The command name in the help: `SUBSET_COMMAND` when the `subset` launcher set it to `subset <tool>` (such as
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
  // snapshots from before a change stay hidden, and those collected after it show. History is the
  // stored file as `/api/history` returns it, except that an unreadable file is an error, not empty.
  const providers = await accounts.profiles().then((profiles) => profiles.map((profile) => profile.provider), () => null);
  const session = identitySession();
  await serveStdio({ version: await packageVersion(), readStatus: () => status({ persist: false, identitySession: session }), readHistory: readStoredHistory, providers, dashboardHtml: dashboardHtmlFile(packageRoot) });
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
  // The browser cookie jar is shared by every port of 127.0.0.1, so the name carries the port.
  const session = createSession(() => `subset_usage_${port}`);
  // The link never has the plain name over http: browsers may look for a `.localhost` name on [::1] first, where
  // another user could listen on this port and read the code. With https, only DevFn's proxy has the certificate.
  let address;
  const openingUrl = () => `${address}/#session=${session.nonce()}`;
  // Two servers must not write the same files: the data directory, and the profiles and preferences.
  const details = { profilesFile, dataRoot, web };
  let claim;
  try {
    await safeAbove(dataRoot);
    for (const folder of [dataRoot, dirname(collectorShim)]) await ownFolder(folder);
    await ownSignIns(resolve(dataRoot, 'codex-accounts'));
    await removeForeignCollectors(dirname(collectorShim));
    claim = await claimServe({ dataDirectory: dataRoot, directories: [dirname(profilesFile)], details, openUrl: openingUrl });
  } catch (error) { process.stderr.write(`Could not start the dashboard: its data folder ${dataRoot} or ${dirname(profilesFile)} cannot be written (${error?.code ?? 'unknown'}).\n`); process.exit(1); }
  if (claim.running) {
    const { running } = claim;
    // Only a dashboard's own link is ever opened, whatever answered on the socket.
    const same = /^(?:http:\/\/127\.0\.0\.1:\d{1,5}|https:\/\/subset-usage\.localhost(?::\d{1,5})?)\/#session=[\w-]+$/.test(running.openUrl ?? '') && Object.keys(details).every((key) => running.details?.[key] === details[key]) && (requested === undefined || running.port === port);
    const name = `Subset usage is already running${running.url ? ` at ${running.url}` : ''}${running.pid ? ` (PID ${running.pid})` : ''}`;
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
  await writeCollectorShim().catch(() => process.stderr.write('Could not write the collector shim; installed status lines may not collect.\n'));
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  // Every accepted Host with the one Origin that belongs to it; filled once the port is known.
  const origins = new Map();
  const server = createServer(async (request, response) => {
    const host = request.headers.host;
    const ownOrigin = origins.get(host);
    if (!ownOrigin) { response.writeHead(403).end(); return; }
    const origin = request.headers.origin;
    if (origin && origin !== ownOrigin) { response.writeHead(403).end(); return; }
    const { pathname: path, searchParams } = new URL(request.url ?? '/', `http://${host}`);
    // API calls need the dashboard's own header, which a cross-site page cannot send without a
    // CORS preflight this server never approves; browsers that report the request site are checked too.
    if (path.startsWith('/api/') && (request.headers['x-subset-request'] !== '1' || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site']))) {
      response.writeHead(403).end(); return;
    }
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // Another local page may frame only the embedded view, which has no controls and calls no API.
    const embedded = (path === '/' || path === '/index.html') && searchParams.get('embedded') === '1';
    response.setHeader('Content-Security-Policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'${embedded ? ' http://127.0.0.1:* http://localhost:*' : ''}`);
    try {
      if (path === '/api/session' && request.method === 'POST') {
        if (origin !== ownOrigin) { response.writeHead(403).end(); return; }
        const nonce = (await readJson(request))?.nonce;
        const opened = session.exchange(nonce);
        if (!opened) { json(response, 401, { error: 'This link was already used.' }); return; }
        removeOpeningPages(dataRoot, nonce);
        response.setHeader('Set-Cookie', opened.cookie);
        json(response, 200, { session: opened.key }); return;
      }
      if (path.startsWith('/api/') && !session.accepts(request.headers.cookie, request.headers['x-subset-session'])) { json(response, 401, { error: 'The dashboard has no session.' }); return; }
      if (path === '/api/status' && request.method === 'GET') {
        const current = await status();
        await recordHistory(current);
        json(response, 200, current); return;
      }
      if (path === '/api/stored-logins' && request.method === 'GET') {
        // Names of the logins the tools hold, never their values, and nothing while local sign-ins are off.
        const { localCredentials } = await accounts.usagePreferences();
        const [pi, opencode, omp, hermes] = localCredentials
          ? await Promise.all(['pi', 'opencode', 'omp', 'hermes'].map((tool) => listStoredLogins(tool)))
          : [[], [], [], []];
        json(response, 200, { pi, opencode, omp, hermes }); return;
      }
      if (path === '/api/preferences' && request.method === 'GET') { json(response, 200, await accounts.usagePreferences()); return; }
      if (path === '/api/history' && request.method === 'GET') { json(response, 200, await loadHistory()); return; }
      if (path === '/api/profiles' && request.method === 'GET') {
        await accounts.ensureDefaultClaude().catch(() => null);
        const profiles = await Promise.all((await accounts.list()).map(async (profile) => {
          if (profile.provider === 'factory-droid') {
            return { ...profile, factoryLaunchCommand: profile.factoryHome === homedir() ? 'droid' : `FACTORY_HOME_OVERRIDE=${shellQuote(profile.factoryHome)} droid` };
          }
          if (profile.provider !== 'claude-code' && profile.provider !== 'antigravity') return profile;
          const command = collectCommand(profile.id);
          return { ...profile, ...(profile.provider === 'claude-code' ? claudeSetup(profile) : { collectCommand: command }),
            collector: await accounts.collectorStatus(profile, command) };
        }));
        json(response, 200, { profiles }); return;
      }
      if (path.startsWith('/api/')) {
        if (request.method !== 'GET' && origin !== ownOrigin) { response.writeHead(403).end(); return; }
        if (path === '/api/profiles' && request.method === 'POST') {
          const body = await readJson(request);
          json(response, 201, await accounts.addProvider(body)); return;
        }
        if (path === '/api/profiles/current' && request.method === 'POST') { json(response, 201, await accounts.addCurrent()); return; }
        if (path === '/api/profiles/claude-default' && request.method === 'POST') { json(response, 201, await accounts.ensureDefaultClaude({ force: true })); return; }
        if (path === '/api/preferences' && request.method === 'PUT') { json(response, 200, await accounts.setUsagePreferences(await readJson(request))); return; }
        if (path === '/api/history' && request.method === 'DELETE') {
          await clearHistory();
          json(response, 200, { cleared: true }); return;
        }
        const resetMatch = path.match(/^\/api\/profiles\/([a-zA-Z0-9_-]{1,64})\/reset$/);
        if (resetMatch && request.method === 'POST') {
          const body = await readJson(request);
          if (typeof body?.idempotencyKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.idempotencyKey)) throw new Error('Invalid reset request.');
          const profile = (await accounts.profiles()).find((item) => item.id === resetMatch[1] && item.provider === 'codex-chatgpt');
          if (!profile) throw new Error('Account was not found.');
          try { json(response, 200, { outcome: await consumeCodexResetCredit(profile, { idempotencyKey: body.idempotencyKey }) }); }
          catch { throw new Error('Codex could not use a reset.'); }
          // The windows changed, also when the answer to the reset was lost.
          finally { throttled.forget(codexKey(profile)); }
          return;
        }
        const collectorMatch = path.match(/^\/api\/profiles\/([a-zA-Z0-9_-]{1,64})\/collector$/);
        if (collectorMatch && request.method === 'POST') { json(response, 200, await accounts.installCollector(collectorMatch[1], collectCommand(collectorMatch[1]))); return; }
        if (collectorMatch && request.method === 'DELETE') { json(response, 200, await accounts.uninstallCollector(collectorMatch[1])); return; }
        const profileMatch = path.match(/^\/api\/profiles\/([a-zA-Z0-9_-]{1,64})$/);
        if (profileMatch && request.method === 'PATCH') {
          const body = await readJson(request);
          if (!body || typeof body !== 'object' || Object.keys(body).some((key) => key !== 'label')) throw new Error('Invalid usage account configuration.');
          json(response, 200, await accounts.renameProfile(profileMatch[1], body.label ?? '')); return;
        }
        if (profileMatch && request.method === 'DELETE') {
          const body = await readJson(request);
          if (body?.confirmation !== profileMatch[1]) throw new Error('Invalid account ID.');
          const removed = await accounts.removeProfile(profileMatch[1]);
          await updateHistory((history) => removeHistoryAccount(history, profileMatch[1]));
          json(response, 200, removed); return;
        }
        if (path === '/api/connections' && request.method === 'POST') {
          const body = await readJson(request);
          json(response, 201, await accounts.startLogin(body?.label)); return;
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
      const known = publicErrors.has(error?.message);
      // A known message without an underlying error is about the request; anything else failed here.
      const fault = !known || !!error?.cause;
      if (fault) logFailure(`${request.method} ${path}`, error);
      json(response, fault ? 500 : 400, { error: known ? error.message : 'Could not update usage accounts. Check the connection configuration.' });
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
  for (const name of ['127.0.0.1', 'localhost', 'subset-usage.localhost']) {
    const { host, origin } = new URL(`http://${name}:${port}`);
    origins.set(host, origin);
  }
  origins.set('subset-usage.localhost', 'https://subset-usage.localhost');
  address = `http://127.0.0.1:${port}`;
  // DevFn may ask its one-time question or wait for its proxy, so stopping has to work from here on.
  const stop = new AbortController();
  const named = attachPlainName(port, stop.signal);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    if (stop.signal.aborted) process.exit(1);
    stop.abort();
    // Browser keep-alive connections would otherwise hold the process open after Ctrl-C.
    server.close();
    server.closeAllConnections();
    // DevFn may first have to finish starting its proxy (10 s) before it can release the name.
    setTimeout(() => process.exit(1), 20_000).unref();
    void Promise.allSettled([accounts.close(), named.then((name) => name.release?.())]).then(([, released]) => {
      if (released.status === 'rejected') process.stderr.write('Could not release https://subset-usage.localhost; DevFn frees it when it is next used.\n');
      process.exit(released.status === 'rejected' ? 1 : 0);
    });
  });
  // A second `serve` gets an answer already while DevFn is asked.
  await claim.ready(address, port).catch((error) => logFailure('recording the dashboard address', error));
  const { url, urls = [], reason } = await named;
  // The name on DevFn's own port, which a browser sends as part of Host and Origin.
  for (const { host, origin } of urls.map((item) => new URL(item))) origins.set(host, origin);
  if (url.startsWith('https:')) address = url;
  if (!stop.signal.aborted) {
    await claim.ready(url, port).catch((error) => logFailure('recording the dashboard address', error));
    process.stdout.write(`Subset usage listening on ${url}\n${reason ? `${reason}\n` : ''}Press Ctrl-C to stop.\n`);
    await showDashboard(openingUrl());
  }
} else {
  process.stderr.write(usage);
  process.exitCode = 2;
}
