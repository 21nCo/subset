import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { credentialEnvAllowed } from '@subset.dev/usage-core';
import { cleanLabel } from '@subset.dev/usage-core/measures';
import { adapterFor } from '@subset.dev/usage-core/providers/registry';
import { readCodexProfile } from '@subset.dev/usage-core/codex';
import { readClaudeAuthStatus } from '@subset.dev/usage-core/claude';
import { withConsent } from '@subset.dev/usage-core/local-auth';
import { sanitizeSnapshot, normalizeSnapshot } from '@subset.dev/usage-core/snapshots';
import { accountsFile, busy, edited, full, keyAccounts, marksOf, maxAccounts, validAccounts, withAccountLock } from './key-accounts.mjs';
import { createKeyStore, reasonOf } from './key-store.mjs';
import { isStateCopy, valueToReplace, writeStateFile } from '@subset.dev/local-access/state-files';
import { accountKeyLeft, cleanKey, copiedOf, createKeyChanges, credentialsOf, isKey, keyKind, keyLeft, namesIn, oldKeyLeft, oneKeyEach,
  referencesOf, removedName, storeError, storedName, storedNamesIn, storedSince } from './stored-keys.mjs';

const validId = /^[a-zA-Z0-9_-]{1,64}$/;
const sourceKey = (profile) => adapterFor(profile.provider).sourceKey(profile);
const maxProfiles = 20;
// Names are optional: '' means "show the account's email". null marks an invalid name.
const labelOf = (value) => value === undefined || value === null ? '' : typeof value === 'string' && value.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : null;
// Earlier versions named default accounts; those names now come from the Default tag and email.
const legacyDefaultLabels = new Set(['Current Codex account', 'Claude Code (default)']);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
export const collectorOffAfterFailedRemoval = 'The account was not removed. Its collector is off. Turn it on again or remove the account once more.';
export const localSignInsOff = 'Turn on local sign-ins in Settings to use this sign-in.';
export function independentUsage(profile, reading) {
  if (!profile || reading?.source.includes(', read through ')) return false;
  if (profile.provider === 'codex-chatgpt') return profile.managed;
  const adapter = adapterFor(profile.provider);
  if (adapter?.collector) return reading?.source === (profile.provider === 'claude-code'
    ? 'Claude Code status-line snapshot' : 'Antigravity CLI status-line snapshot');
  return !!(profile.credentials || profile.credentialEnv) || adapter?.info.signIn === 'env-key';
}
/** The account a Subset collector command collects for, or null for any other status line. */
export const collectorAccountId = (command) => {
  const match = /(?: collect|subset-usage-collect(?:-[0-9a-f]{10})?'?) --account '?([a-zA-Z0-9_-]{1,64})'?\s*$/.exec(command);
  return match ? match[1] : null;
};
// A Claude Code config directory (CLAUDE_CONFIG_DIR) is the documented boundary for side-by-side accounts.
const configDirOf = (value) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) return null;
  const trimmed = value.trim();
  const expanded = trimmed === '~' ? homedir() : trimmed.startsWith('~/') ? join(homedir(), trimmed.slice(2)) : trimmed;
  return isAbsolute(expanded) ? resolve(expanded) : null;
};
const canonical = async (path) => { try { return await realpath(path); } catch { return resolve(path); } };
// The file a settings path writes to: a symlink's destination, even when that destination does not exist yet.
const settingsTarget = async (path) => {
  try { return await realpath(path); }
  catch {
    try { return resolve(dirname(path), await readlink(path)); } catch { return resolve(path); }
  }
};
// Claude Code stores session transcripts under <config dir>/projects/<project>/<session>.jsonl.
const transcriptConfigDir = (input) => {
  const path = object(input)?.transcript_path;
  if (typeof path !== 'string' || !isAbsolute(path)) return null;
  const parts = resolve(path).split(sep);
  const index = parts.length - 3;
  return index >= 1 && parts[index] === 'projects' ? parts.slice(0, index).join(sep) || sep : null;
};

export function createAccounts({
  profilesFile = resolve(homedir(), '.config/subset/codex-profiles.json'),
  managedRoot = resolve(homedir(), '.local/share/subset/codex-accounts'),
  snapshotRoot = resolve(homedir(), '.local/share/subset/usage-snapshots'),
  currentHome = resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex')),
  codexBinary = 'codex',
  loginTimeoutMs = 15 * 60_000,
  defaultClaudeConfigDir = resolve(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')),
  preferencesFile = join(dirname(profilesFile), 'usage-preferences.json'),
  // The reader decides itself whether a directory is Claude Code's built-in one (~/.claude).
  readClaudeAuth = (configDir) => readClaudeAuthStatus(configDir),
  antigravitySettingsFile = join(homedir(), '.gemini', 'antigravity-cli', 'settings.json'),
  keyStore = createKeyStore(),
} = {}) {
  snapshotRoot = resolve(snapshotRoot);
  // Last collector run per account (time and outcome only), so the dashboard can explain missing quota.
  const runRoot = join(dirname(snapshotRoot), 'collector-runs');
  const runFile = (id) => join(runRoot, `${id}.json`);
  async function recordRun(id, result) {
    try {
      await mkdir(runRoot, { recursive: true, mode: 0o700 });
      const temporary = `${runFile(id)}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify({ schemaVersion: 1, at: new Date().toISOString(), result }), { mode: 0o600, flag: 'wx' });
      await rename(temporary, runFile(id)).catch(async () => { await rm(temporary, { force: true }); });
    } catch { /* diagnostics are best effort */ }
  }
  async function lastRun(id) {
    try {
      const value = object(JSON.parse(await readFile(runFile(id), 'utf8')));
      return value && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) && ['saved', 'no-quota', 'wrong-directory'].includes(value.result)
        ? { at: value.at, result: value.result } : null;
    } catch { return null; }
  }
  defaultClaudeConfigDir = resolve(defaultClaudeConfigDir);
  const connections = new Map();
  let writeQueue = Promise.resolve();
  // Preference writes are read-modify-write too; they get their own queue because profile
  // mutations (account removal) also update preferences.
  let preferenceQueue = Promise.resolve();
  function updatePreferences(change, still) {
    const operation = preferenceQueue.then(async () => {
      const next = change(await valueToReplace(preferencesFile, undefined, still) ?? {});
      still?.();
      await writePreferences(next);
    });
    preferenceQueue = operation.catch(() => {});
    return operation;
  }

  async function presentProfiles() {
    let value;
    try { value = JSON.parse(await readFile(profilesFile, 'utf8')); }
    catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw new Error('Could not read usage profiles configuration.', { cause: error });
    }
    if (!Array.isArray(value) || value.length > maxProfiles) throw new Error('Usage profiles configuration must contain at most 20 profiles.');
    const ids = new Set();
    const sources = new Set();
    const claudeConfigDirs = new Set();
    return value.map((item) => {
      const invalid = 'Invalid usage profile configuration.';
      if (!object(item)) throw new Error(invalid);
      const provider = item.provider === undefined ? 'codex-chatgpt' : item.provider;
      const adapter = adapterFor(provider);
      const label = labelOf(item.label);
      if (adapter?.kind !== 'present' || label === null) throw new Error(invalid);
      const profile = adapter.parseAccount({ ...item, provider, label });
      if (!profile) throw new Error(invalid);
      if (legacyDefaultLabels.has(label) && (profile.id === 'current' || profile.id.startsWith('claude_default'))) profile.label = '';
      const source = sourceKey(profile);
      if (ids.has(profile.id) || sources.has(source) || claudeConfigDirs.has(profile.claudeConfigDir)) {
        throw new Error('Duplicate usage profile configuration.');
      }
      ids.add(profile.id);
      sources.add(source);
      if (profile.claudeConfigDir) claudeConfigDirs.add(profile.claudeConfigDir);
      return { ...profile, ...marksOf(item), ...copiedOf(item) };
    });
  }

  const directory = dirname(profilesFile);
  // One list for each profiles file: a folder can have several, and each knows only its own accounts.
  const listName = 'usage-key-changes-';
  const changesOf = (name) => createKeyChanges({ file: join(directory, listName + name), keyStore,
    accountFiles: [...new Set([join(directory, name), profilesFile])].map((file) => [file, Array.isArray]).concat([[accountsFile(directory), validAccounts]]) });
  const keyChanges = changesOf(basename(profilesFile));
  async function otherKeyChanges() {
    const names = await readdir(directory).catch((error) => {
      if (error?.code === 'ENOENT') return [];
      throw error;
    });
    return names.filter((name) => name.startsWith(listName) && !isStateCopy(name) && name !== listName + basename(profilesFile))
      .map((name) => changesOf(name.slice(listName.length)));
  }
  async function profiles() {
    const present = await presentProfiles();
    for (const profile of present) if (profile.provider === 'codex-chatgpt') {
      profile.managed = profile.codexHome === join(managedRoot, profile.id)
        && await canonical(profile.codexHome) === join(await canonical(managedRoot), profile.id);
    }
    const keys = await keyAccounts(directory, present);
    return [...present, ...keys.profiles];
  }

  function enqueue(run) {
    const operation = writeQueue.then(run);
    writeQueue = operation.catch(() => {});
    return operation;
  }

  function changeSettings(change, still) {
    return withAccountLock(directory, async () => {
      const existing = await presentProfiles();
      const keys = await keyAccounts(directory, existing, true);
      const { next, result, saveError, saveKeyAccount, fresh, old, account, left } = await change(existing, keys);
      const save = async () => {
        await saveKeyAccount?.();
        try {
          if (next) await writeStateFile(profilesFile, JSON.stringify(next, null, 2) + '\n');
        } catch (error) {
          if (saveError) throw new Error(saveError, { cause: error });
          throw error;
        }
      };
      // Accounts that read variables never come near the key store.
      if (fresh?.size || old?.length) await keyChanges.change({ fresh, old, account, left, save, still });
      else { still?.(); await save(); }
      return result;
    });
  }

  /** `still` throws when the browser that asked was removed meanwhile. Nothing is saved then. */
  const mutate = (change, still) => enqueue(() => changeSettings(change, still));
  /** Ends when every change that has begun is saved or given up. */
  const settled = () => enqueue(() => {});
  const limit = (present, keys, addingKey = false) => {
    if (!addingKey && present.length >= maxProfiles) return 'The dashboard already has 20 accounts.';
    if (present.length + keys.profiles.length >= maxAccounts) return full;
    return null;
  };
  const taken = (present, keys, id) => present.some((item) => item.id === id) || keys.profiles.some((item) => item.id === id);

  /** The value of a variable this provider may read, or undefined. */
  const variableKey = (provider, slot, name) => credentialEnvAllowed(provider, name, slot) && Object.hasOwn(process.env, name)
    ? process.env[name]?.trim() || undefined : undefined;

  /** What may be shown of each account's keys: names of variables, and of a stored key only its day. */
  async function shownKeys(configured, setup) {
    const shown = new Map();
    let down = false;
    for (const profile of configured) {
      const credentials = {};
      const storedKeys = {};
      for (const [slot, name] of Object.entries(credentialsOf(profile))) {
        const kind = keyKind(name);
        if (kind === 'variable') { credentials[slot] = name; continue; }
        storedKeys[slot] = kind === 'removed' ? { removed: true } : { since: storedSince(name) };
        const from = setup && profile.copiedFrom && Object.hasOwn(profile.copiedFrom, slot) ? profile.copiedFrom[slot] : undefined;
        const value = variableKey(profile.provider, slot, from);
        if (!value) continue;
        if (kind === 'removed') storedKeys[slot].variable = { name: from, same: false };
        else if (!down) {
          try { storedKeys[slot].variable = { name: from, same: await keyStore.get(name) === value }; }
          catch { down = true; }
        }
      }
      shown.set(profile, { credentials, ...(Object.keys(storedKeys).length ? { storedKeys } : {}) });
    }
    return shown;
  }

  async function list({ setup = false } = {}) {
    const configured = await profiles();
    const keys = await shownKeys(configured, setup);
    return configured.map((profile) => ({
      id: profile.id, label: profile.label, provider: profile.provider, managed: profile.managed ?? false,
      current: profile.codexHome === currentHome, ...marksOf(profile),
      ...(profile.credentials ? { credentials: keys.get(profile).credentials, ...(profile.scope ? { scope: profile.scope } : {}) } : {}),
      ...(setup && profile.credentialEnv && credentialEnvAllowed(profile.provider, profile.credentialEnv, 'key')
        ? { credentials: keys.get(profile).credentials, ...(profile.cursorUserId ? { scope: profile.cursorUserId } : {}) } : {}),
      ...(keys.get(profile).storedKeys ? { storedKeys: keys.get(profile).storedKeys } : {}),
      ...(profile.claudeConfigDir ? { claudeConfigDir: profile.claudeConfigDir, defaultClaude: profile.claudeConfigDir === defaultClaudeConfigDir } : {}),
      ...(profile.factoryHome ? { factoryHome: profile.factoryHome, apiKeyConfigured: !!profile.credentialEnv } : {}),
      ...(adapterFor(profile.provider)?.setup === 'tool' ? { apiKeyConfigured: !!profile.credentialEnv } : {}),
      ...(profile.login ? { login: profile.login } : {}), ...(profile.entryId ? { entryId: profile.entryId } : {}) }));
  }

  async function addCurrent(still) {
    const profile = { id: 'current', label: '', provider: 'codex-chatgpt', codexHome: currentHome, managed: false };
    const account = await withConsent(requireLocal, () => readCodexProfile(profile, { codexBinary }));
    if (!['ok', 'partial'].includes(account.state)) throw new Error('Codex on this computer is not signed in with a ChatGPT account.');
    return mutate(async (existing, keys) => {
      await requireLocal();
      const found = existing.find((item) => item.codexHome === currentHome);
      if (found) return { result: { id: found.id, label: found.label } };
      if (existing.some((item) => item.snapshotFile === currentHome)) throw new Error('Duplicate usage profile configuration.');
      const reason = limit(existing, keys);
      if (reason) throw new Error(reason);
      const id = taken(existing, keys, profile.id) ? `current_${randomUUID().slice(0, 8)}` : profile.id;
      const added = { ...profile, id };
      return { next: [...existing, added], result: { id, label: added.label } };
    }, still);
  }

  const renameProfile = (id, label) => patchProfile(id, { label });

  async function patchProfile(id, input, still) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('Invalid account ID.');
    if (!object(input) || Object.keys(input).some((key) => key !== 'label'
      && (!['hidden', 'pinned'].includes(key) || typeof input[key] !== 'boolean'))) {
      throw new Error('Invalid usage account configuration.');
    }
    // An empty PATCH has always cleared the name.
    const changes = { ...input };
    if (!Object.keys(input).length || Object.hasOwn(input, 'label')) {
      changes.label = labelOf(input.label);
      if (changes.label === null || cleanLabel(changes.label) !== changes.label) throw new Error('Enter an account name of at most 80 characters.');
    }
    return mutate(async (existing, keys) => {
      const index = existing.findIndex((item) => item.id === id);
      still?.();
      const updated = index < 0 ? await keys.change(id, changes) : edited(existing[index], changes);
      if (index >= 0) existing[index] = updated;
      return { next: index >= 0 ? existing : null, result: { id, label: updated.label, ...marksOf(updated) } };
    }, still);
  }

  async function removeProfile(id, still) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('Invalid account ID.');
    return enqueue(async () => {
      // A removal that has begun with the status line of the CLI goes on to its end.
      let begun = false;
      const asked = () => { if (!begun) still?.(); };
      const profile = (await presentProfiles()).find((item) => item.id === id);
      if (!profile) return changeSettings(async (_, keys) => {
        asked();
        return { saveKeyAccount: () => keys.change(id, null), result: { id }, account: id, old: keys.storedNames(id), left: accountKeyLeft };
      }, asked);
      await changeSettings(async (existing) => {
        if (!existing.some((item) => item.id === id && sourceKey(item) === sourceKey(profile))) throw new Error('Account was not found.');
        const hadCollector = !!await readChain(id);
        asked();
        begun = hadCollector;
        try { await uninstallCollector(id); }
        catch { throw new Error('Could not restore the CLI status line for this account. Fix its settings.json, then remove the account again.'); }
        return { next: existing.filter((item) => item.id !== id), account: id, old: storedNamesIn(profile), left: accountKeyLeft,
          saveError: hadCollector ? collectorOffAfterFailedRemoval : undefined };
      }, asked);
      await rm(runFile(id), { force: true }).catch(() => {});
      if (profile.claudeConfigDir === defaultClaudeConfigDir) await setDefaultClaudeDismissed(true);
      if (profile.managed && profile.codexHome === join(managedRoot, profile.id)) {
        await rm(profile.codexHome, { recursive: true, force: true });
      } else if (profile.managed && adapterFor(profile.provider).collector && profile.snapshotFile === join(snapshotRoot, `${profile.id}.json`)) {
        await rm(profile.snapshotFile, { force: true });
      }
      return { id };
    });
  }

  const invalid = 'Invalid usage account configuration.';
  // A pasted key stays beside its candidate, never on it: whoever prints or saves a profile cannot reach it.
  const pastedKeys = new WeakMap();
  const secretsOf = (profile) => pastedKeys.get(profile);
  const origins = new WeakMap();

  /** New references for the pasted keys, and the keys by reference. */
  function pasted(adapter, keys) {
    if (!object(keys)) throw new Error(invalid);
    const names = {};
    const secrets = new Map();
    for (const slot of Object.keys(keys)) {
      const field = adapter.info.credentials.find((item) => item.slot === slot);
      if (!field) throw new Error(invalid);
      names[slot] = storedName(field.suggestedEnv, new Date());
      secrets.set(names[slot], cleanKey(keys[slot]));
    }
    return { names, secrets };
  }

  function withSecrets(profile, secrets) {
    const texts = [profile.label, profile.scope, profile.cursorUserId, profile.factoryHome];
    // A key pasted into another field too would be saved with the account.
    for (const key of secrets.values()) if (key.length >= 8 && texts.some((text) => text?.includes(key))) throw new Error(invalid);
    pastedKeys.set(profile, secrets);
    return profile;
  }

  function requireOwnKeys(profile, env) {
    const values = Object.values(credentialsOf(profile)).map((name) => secretsOf(profile)?.get(name) ?? env[name]?.trim()).filter(Boolean);
    if (new Set(values).size !== values.length) throw new Error(oneKeyEach);
    if ([profile.scope, profile.cursorUserId].some((id) => values.some((key) => id?.includes(key)))) throw new Error(invalid);
    return profile;
  }

  function candidateFor(input) {
    // A reference from outside could make an account read, or delete, another account's key.
    if (!object(input) || namesIn(input).length) throw new Error(invalid);
    const { keys, ...rest } = input;
    if (keys === undefined || (object(keys) && !Object.keys(keys).length)) return requireOwnKeys(plainCandidate(rest), process.env);
    const adapter = adapterFor(rest.provider);
    if (!adapter || adapter.setup === 'home') throw new Error('Unsupported usage provider.');
    const { credentials = {} } = rest;
    if (!object(keys) || !object(credentials) || Object.keys(credentials).some((slot) => Object.hasOwn(keys, slot))) throw new Error(invalid);
    const { names, secrets } = pasted(adapter, keys);
    const candidate = withSecrets(plainCandidate({ ...rest, credentials: { ...credentials, ...names } }), secrets);
    requireOwnKeys(candidate, process.env);
    return candidate;
  }

  function plainCandidate(input) {
    const { provider, credentials, scope } = input;
    const adapter = adapterFor(provider);
    if (!adapter || adapter.setup === 'home') throw new Error('Unsupported usage provider.');
    const label = labelOf(input.label);
    if (label === null) throw new Error('Enter an account name of at most 80 characters.');
    const id = provider + '_' + randomUUID();
    if (adapter.kind === 'key') {
      if (Object.keys(input).some((key) => !['provider', 'label', 'credentials', 'scope'].includes(key))) throw new Error(invalid);
      const candidate = adapter.parseAccount({ ...input, id, label });
      if (!candidate) throw new Error(invalid);
      return candidate;
    }
    if (credentials !== undefined || scope !== undefined) {
      if (!object(credentials) || Object.keys(credentials).length !== 1 || !Object.hasOwn(credentials, 'key')
        || !credentialEnvAllowed(provider, credentials.key, 'key')
        || Object.keys(input).some((key) => !['provider', 'label', 'credentials', 'scope', 'factoryHome'].includes(key))) throw new Error(invalid);
      input = { provider, label, credentialEnv: credentials.key, cursorUserId: scope, factoryHome: input.factoryHome };
    }
    if (Object.keys(input).some((key) => !['provider', 'label', 'credentialEnv', 'cursorUserId', 'claudeConfigDir', 'factoryHome', 'login', 'entryId'].includes(key))) throw new Error(invalid);
    const { login, entryId, cursorUserId } = input;
    const chooseLogin = 'Choose which stored login to read.';
    const candidate = { id, label, provider, managed: !!adapter.collector };
    if (adapter.collector) candidate.snapshotFile = join(snapshotRoot, id + '.json');
    if (input.claudeConfigDir !== undefined && input.claudeConfigDir !== '') {
      const dir = configDirOf(input.claudeConfigDir);
      if (adapter.collector !== 'config' || !dir) throw new Error('Enter the Claude Code config directory as an absolute or ~/ path.');
      candidate.claudeConfigDir = dir;
    }
    if (adapter.setup === 'optional-home') {
      candidate.factoryHome = input.factoryHome === undefined || input.factoryHome === '' ? homedir() : configDirOf(input.factoryHome);
      if (!candidate.factoryHome) throw new Error('Enter the Factory home as an absolute or ~/ path.');
    } else if (input.factoryHome !== undefined) throw new Error(invalid);
    if (cursorUserId !== undefined) {
      if (adapter.setup !== 'member') throw new Error(invalid);
      candidate.cursorUserId = cursorUserId;
    }
    if (input.credentialEnv !== undefined && (input.credentialEnv !== '' || adapter.collector)) {
      if (!adapter.info.credentials.length) throw new Error(invalid);
      candidate.credentialEnv = input.credentialEnv;
    }
    if (adapter.loginKinds) Object.assign(candidate, { login, entryId });
    else if (login !== undefined || entryId !== undefined) throw new Error(chooseLogin);
    const added = adapter.parseAccount(candidate);
    if (!added) throw new Error(adapter.loginKinds ? chooseLogin : invalid);
    // Older files may name a different provider's variable. Keep listing those accounts,
    // but reject that name at setup and again before a reader can send the value.
    if (added.credentialEnv && !credentialEnvAllowed(provider, added.credentialEnv)) {
      throw new Error("Use a variable name that includes the provider's name, such as CURSOR_TEAM_KEY.");
    }
    return added;
  }

  async function addProvider(input, still) {
    const added = candidateFor(input);
    const { id, label, provider } = added;
    const fresh = secretsOf(added);
    return mutate(async (existing, keys) => {
      const reason = limit(existing, keys, !!added.credentials);
      if (reason) throw new Error(reason);
      if (taken(existing, keys, id)) throw new Error('Duplicate usage profile configuration.');
      if (added.credentials) return { saveKeyAccount: () => keys.add(added), fresh, result: { id, label, provider } };
      if (added.claudeConfigDir && existing.some((p) => p.claudeConfigDir === added.claudeConfigDir)) {
        throw new Error('Another Claude Code account already uses this config directory.');
      }
      if (existing.some((p) => sourceKey(p) === sourceKey(added))) throw new Error('Duplicate usage profile configuration.');
      return { next: [...existing, added], fresh, result: { id, label, provider } };
    }, still);
  }

  const requireId = (id) => { if (typeof id !== 'string' || !validId.test(id)) throw new Error('Invalid account ID.'); };
  const accountIn = (configured, id) => {
    const profile = configured.find((item) => item.id === id);
    if (!profile) throw new Error('Account was not found.');
    return profile;
  };
  const withCredentials = (profile, credentials) => profile.credentials ? { ...profile, credentials } : { ...profile, credentialEnv: credentials.key };

  /** The account as it would be with other keys, to ask the provider first. It is not saved. */
  async function keysCandidate(id, input) {
    requireId(id);
    if (!object(input) || namesIn(input).length) throw new Error(invalid);
    const { scope, ...source } = input;
    if (Object.keys(source).length !== 1) throw new Error(invalid);
    const profile = accountIn(await profiles(), id);
    const adapter = adapterFor(profile.provider);
    // An ID comes only with a pasted second key, which cannot be tried without one, for an account that has none yet.
    if (scope !== undefined && (!object(source.keys) || !profile.credentials || profile.scope !== undefined
      || !adapter?.info.credentials.some(({ slot, required }) => !required && Object.hasOwn(source.keys, slot)))) throw new Error(invalid);
    const current = credentialsOf(profile);
    // Without a credential the account reads a local sign-in, which may be another account's.
    if (!adapter || !Object.keys(current).length) throw new Error(invalid);
    const copiedFrom = { ...profile.copiedFrom };
    let change;
    if (input.fromVariables === true) {
      const values = {};
      for (const { slot } of adapter.info.credentials) {
        const from = Object.hasOwn(current, slot) && keyKind(current[slot]) === 'variable' ? current[slot]
          : Object.hasOwn(copiedFrom, slot) ? copiedFrom[slot] : undefined;
        const value = variableKey(profile.provider, slot, from);
        if (!value) continue;
        values[slot] = value;
        copiedFrom[slot] = from;
      }
      change = pasted(adapter, values);
    } else {
      change = pasted(adapter, input.keys);
      for (const slot of Object.keys(change.names)) delete copiedFrom[slot];
    }
    if (!change.secrets.size) throw new Error(invalid);
    const parsed = adapter.parseAccount({ ...withCredentials(profile, { ...current, ...change.names }), ...(scope === undefined ? {} : { scope }), id: `${profile.provider}_${randomUUID()}` });
    if (!parsed) throw new Error(invalid);
    const candidate = withSecrets({ ...parsed, ...(Object.keys(copiedFrom).length ? { copiedFrom } : {}) }, change.secrets);
    const { env, missing } = await keysFor(candidate);
    const unreadable = missing.find((entry) => reasonOf(entry) === entry.reason);
    if (scope !== undefined && unreadable) throw storeError(unreadable.reason);
    if (scope !== undefined && missing.length) throw new Error(invalid);
    requireOwnKeys(candidate, env);
    origins.set(candidate, { id, credentials: JSON.stringify(current), scope: profile.scope });
    return candidate;
  }

  /** What to save when an account gets other credentials, in whichever file it stands. */
  function rekeyed(existing, keys, profile, credentials, copiedFrom, scope = profile.scope) {
    const kept = Object.values(credentials);
    const change = { result: { id: profile.id }, account: profile.id, left: oldKeyLeft,
      old: storedNamesIn(credentialsOf(profile)).filter((name) => !kept.includes(name)) };
    if (profile.credentials) return { ...change, saveKeyAccount: () => keys.change(profile.id, { credentials, copiedFrom, ...(scope === undefined ? {} : { scope }) }) };
    return { ...change, next: existing.map((item) => item === profile ? { ...withCredentials(item, credentials), copiedFrom } : item) };
  }

  async function saveKeys(id, candidate, still) {
    requireId(id);
    const origin = origins.get(candidate);
    if (origin?.id !== id) throw new Error(invalid);
    return mutate(async (existing, keys) => {
      const profile = accountIn([...existing, ...keys.profiles], id);
      if (profile.provider !== candidate.provider || JSON.stringify(credentialsOf(profile)) !== origin.credentials
        || profile.scope !== origin.scope) throw new Error(busy);
      return { ...rekeyed(existing, keys, profile, credentialsOf(candidate), candidate.copiedFrom, candidate.scope), fresh: secretsOf(candidate) };
    }, still);
  }

  async function removeKeys(id, still) {
    requireId(id);
    return mutate(async (existing, keys) => {
      still?.();
      const configured = [...existing, ...keys.profiles];
      const profile = accountIn(configured, id);
      const adapter = adapterFor(profile.provider);
      if (!adapter) throw new Error('Unsupported usage provider.');
      const credentials = { ...credentialsOf(profile) };
      const copiedFrom = { ...profile.copiedFrom };
      const fields = adapter.info.credentials.filter(({ slot }) => keyKind(credentials[slot]) === 'stored');
      if (!fields.length) {
        // Asked again after the store did not delete the key: only its answer says that the key is gone.
        const others = keys.profiles.includes(profile) ? await otherKeyChanges() : [];
        // One list that cannot be read must not hide the key that waits in another.
        let waiting = false;
        for (const changes of [keyChanges, ...others]) {
          const left = await changes.sweep({ keepList: changes !== keyChanges, still, account: id });
          if (!left || left.length) waiting = true;
        }
        if (waiting) throw keyLeft(oldKeyLeft);
        return { result: { id } };
      }
      for (const { slot, suggestedEnv, required } of fields) {
        if (required) { credentials[slot] = removedName(suggestedEnv); continue; }
        delete credentials[slot];
        delete copiedFrom[slot];
      }
      // Without any key an account of Amp, Devin or Droid would read this computer's own sign-in, which can be another
      // person's account. Without its optional key it can also become the same as another account, and a file with two
      // of them cannot be read. In both cases it says that its key was removed.
      const source = adapter.sourceKey(withCredentials(profile, credentials));
      if (!Object.keys(credentials).length || configured.some((item) => item !== profile && item.provider === profile.provider && adapter.sourceKey(item) === source)) {
        for (const { slot, suggestedEnv } of fields) credentials[slot] = removedName(suggestedEnv);
      }
      return rekeyed(existing, keys, profile, credentials, Object.keys(copiedFrom).length ? copiedFrom : undefined);
    }, still);
  }

  /** The environment to read one account with. Only this account's keys are in it, under their references. */
  async function keysFor(profile) {
    const references = referencesOf(profile);
    if (!references.length) return { env: process.env, missing: [] };
    const env = { ...process.env };
    const missing = [];
    let down;
    for (const [slot, name] of references) {
      delete env[name];
      const own = secretsOf(profile)?.get(name);
      if (own) { env[name] = own; continue; }
      if (keyKind(name) === 'removed') { missing.push({ slot, reason: 'removed' }); continue; }
      let reason = down ?? 'gone';
      if (!down && credentialEnvAllowed(profile.provider, name, slot)) {
        try {
          const key = await keyStore.get(name);
          if (isKey(key)) { env[name] = key; continue; }
        } catch (error) { reason = down = reasonOf(error); }
      }
      missing.push({ slot, reason });
    }
    return { env, missing };
  }

  const keyStoreState = async () => {
    try { return await keyStore.available(); }
    catch (error) { return { ok: false, reason: reasonOf(error) === 'locked' ? 'locked' : 'unavailable' }; }
  };

  /** Deletes the keys a stopped server left without an account. The store is not loaded when there are none. */
  const sweepKeys = () => enqueue(async () => {
    if (await keyChanges.waiting()) await withAccountLock(directory, () => keyChanges.sweep());
    // The accounts with keys are shared by all profiles files of the folder, so a key that another one left is deleted too.
    // A copy of a list is no list: its name does not say which accounts the keys belong to.
    for (const changes of await otherKeyChanges()) {
      if (await changes.waiting()) await withAccountLock(directory, () => changes.sweep({ keepList: true }));
    }
  });

  async function preferences() {
    try { return object(JSON.parse(await readFile(preferencesFile, 'utf8'))) ?? {}; }
    catch { return {}; }
  }

  const loginStartOffered = async () => (await preferences()).loginStartOffered === true;
  const endLoginStartOffer = (still) => updatePreferences((current) => ({ ...current, loginStartOffered: true }), still);

  async function setDefaultClaudeDismissed(dismissed) {
    await updatePreferences((current) => ({ ...current, defaultClaudeDismissed: dismissed }));
  }

  async function writePreferences(next) {
    await writeStateFile(preferencesFile, `${JSON.stringify(next, null, 2)}\n`);
  }

  /**
   * The default Claude Code account as it would be added, without saving it: read-only commands
   * such as `status` show it transiently. Null when dismissed, already configured, or signed out.
   */
  async function defaultClaudeCandidate() {
    if ((await preferences()).defaultClaudeDismissed === true) return null;
    const configured = await profiles();
    if (configured.some((profile) => profile.claudeConfigDir === defaultClaudeConfigDir) || configured.length >= maxAccounts
      || configured.filter((item) => adapterFor(item.provider)?.kind === 'present').length >= maxProfiles) return null;
    if (!await canReadLocal() || !(await readClaudeAuth(defaultClaudeConfigDir))?.loggedIn || !await canReadLocal()) return null;
    const id = configured.some((profile) => profile.id === 'claude_default') ? null : 'claude_default';
    return id ? { id, label: '', provider: 'claude-code', managed: true, snapshotFile: join(snapshotRoot, `${id}.json`), claudeConfigDir: defaultClaudeConfigDir } : null;
  }

  // Shows the default Claude Code sign-in without setup unless the user removed it.
  async function ensureDefaultClaude({ force = false, still } = {}) {
    if (!await canReadLocal()) { if (force) throw new Error(localSignInsOff); return null; }
    if (!force && (await preferences()).defaultClaudeDismissed === true) return null;
    const configured = await profiles();
    const found = configured.find((profile) => profile.claudeConfigDir === defaultClaudeConfigDir);
    if (found) return { id: found.id, label: found.label, provider: found.provider };
    if (!await canReadLocal()) { if (force) throw new Error(localSignInsOff); return null; }
    const auth = await readClaudeAuth(defaultClaudeConfigDir);
    if (!auth?.loggedIn) {
      if (force) throw new Error('The default Claude Code config directory is not signed in.');
      return null;
    }
    const result = await mutate(async (existing, keys) => {
      if (!await canReadLocal()) { if (force) throw new Error(localSignInsOff); return { result: null }; }
      const current = existing.find((profile) => profile.claudeConfigDir === defaultClaudeConfigDir);
      if (current) return { result: { id: current.id, label: current.label, provider: current.provider } };
      const reason = limit(existing, keys);
      if (reason) {
        if (force) throw new Error(reason);
        return { result: null };
      }
      const id = taken(existing, keys, 'claude_default') ? `claude_default_${randomUUID().slice(0, 8)}` : 'claude_default';
      const added = { id, label: '', provider: 'claude-code', managed: true, snapshotFile: join(snapshotRoot, `${id}.json`), claudeConfigDir: defaultClaudeConfigDir };
      return { next: [...existing, added], result: { id, label: added.label, provider: added.provider } };
    }, still);
    if (force && result) await setDefaultClaudeDismissed(false);
    return result;
  }

  /**
   * Server-side settings. Local sign-ins stay off until the user answers the first-run question,
   * which the dashboard shows while `localCredentialsChosen` is false.
   */
  async function usagePreferences() {
    const value = await preferences();
    return { localCredentials: value.localCredentials === true, localCredentialsChosen: typeof value.localCredentials === 'boolean' };
  }
  const canReadLocal = async (profile) => independentUsage(profile) || (await usagePreferences()).localCredentials;
  const requireLocal = async (profile) => { if (!await canReadLocal(profile)) throw new Error(localSignInsOff); };

  async function setUsagePreferences(input, still) {
    if (!object(input) || Object.keys(input).some((key) => key !== 'localCredentials') || typeof input.localCredentials !== 'boolean') throw new Error('Invalid settings.');
    await updatePreferences((current) => ({ ...current, localCredentials: input.localCredentials }), still);
    return usagePreferences();
  }

  async function captureSnapshot(id, input, { env } = {}) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('Invalid account ID.');
    return enqueue(async () => {
      const profile = (await presentProfiles()).find((item) => item.id === id);
      if (!profile) throw new Error('Account was not found.');
      if (!adapterFor(profile.provider).collector) throw new Error('This account does not support quota snapshots.');
      if (profile.claudeConfigDir) {
        // The transcript path survives Claude Code's subprocess env scrub; CLAUDE_CONFIG_DIR may not.
        const envDir = typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR ? configDirOf(env.CLAUDE_CONFIG_DIR) : null;
        const observed = transcriptConfigDir(input) ?? envDir;
        if (observed && await canonical(observed) !== await canonical(profile.claudeConfigDir)) {
          await recordRun(id, 'wrong-directory');
          throw new Error('This collector ran under a different Claude Code config directory than its account.');
        }
      }
      const observedAt = new Date();
      const data = sanitizeSnapshot(profile, input);
      const normalized = normalizeSnapshot(profile, data, observedAt);
      // Startup statusline payloads have no quota; keep the last useful observation.
      if (!normalized.windows.some((window) => window.usedPercent !== null || window.remainingPercent !== null)) {
        await recordRun(id, 'no-quota');
        return { id, state: normalized.state };
      }
      const envelope = { schemaVersion: 1, provider: profile.provider, accountId: id, observedAt: observedAt.toISOString(), data };
      const temporary = `${profile.snapshotFile}.${randomUUID()}.tmp`;
      try {
        await mkdir(dirname(profile.snapshotFile), { recursive: true, mode: 0o700 });
        await writeFile(temporary, `${JSON.stringify(envelope)}\n`, { mode: 0o600, flag: 'wx' });
        await rename(temporary, profile.snapshotFile);
        // CLI collectors run in separate processes from account removal.
        const current = (await presentProfiles()).find((item) => item.id === id);
        if (!current || current.provider !== profile.provider || current.snapshotFile !== profile.snapshotFile) {
          if (profile.managed && profile.snapshotFile === join(snapshotRoot, `${id}.json`)) await rm(profile.snapshotFile, { force: true });
          throw new Error('Account changed during quota collection.');
        }
      } catch {
        throw new Error('Could not save usage quota snapshot.');
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
      await recordRun(id, 'saved');
      return { id, state: normalized.state };
    });
  }

  // Collector installation edits one provider settings file, only on an explicit request.
  // The replaced statusLine is kept in a Subset-owned file so the collector can keep running it and removal can restore it.
  const chainFile = (id) => join(snapshotRoot, `${id}.statusline.json`);
  const maxSettingsBytes = 1024 * 1024;

  function settingsFileFor(profile) {
    const collector = adapterFor(profile.provider)?.collector;
    if (collector === 'config') return profile.claudeConfigDir ? join(profile.claudeConfigDir, 'settings.json') : null;
    if (collector === 'shared') return antigravitySettingsFile;
    return null;
  }

  async function readSettings(file) {
    let text;
    try { text = await readFile(file, 'utf8'); }
    catch (error) {
      if (error?.code === 'ENOENT') return {};
      throw new Error('Could not read the CLI settings file.', { cause: error });
    }
    if (text.length > maxSettingsBytes) throw new Error('The CLI settings file is too large to update safely.');
    if (!text.trim()) return {};
    let value;
    try { value = JSON.parse(text); } catch { throw new Error('The CLI settings file is not valid JSON. Fix it or set up the collector manually.'); }
    if (!object(value)) throw new Error('The CLI settings file is not valid JSON. Fix it or set up the collector manually.');
    return value;
  }

  async function writeSettings(path, value) {
    // Write through a symlink (for example a settings.json managed in a dotfiles repository)
    // instead of replacing the link with a regular file.
    const file = await settingsTarget(path);
    let mode = 0o600;
    try { mode = (await stat(file)).mode & 0o777; } catch { /* new file */ }
    const temporary = `${file}.subset-${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode, flag: 'wx' });
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }

  const writeChain = (id, chain) => writeStateFile(chainFile(id), `${JSON.stringify({ schemaVersion: 1, ...chain })}\n`);

  async function readChain(id) {
    try {
      const value = object(JSON.parse(await readFile(chainFile(id), 'utf8')));
      if (!value || typeof value.command !== 'string' || typeof value.settingsFile !== 'string') return null;
      const previous = object(value.previous);
      return { command: value.command, settingsFile: value.settingsFile, installedAt: typeof value.installedAt === 'string' ? value.installedAt : null, previous: previous && typeof previous.command === 'string' && previous.command.length <= 65536 ? previous : null };
    } catch { return null; }
  }

  async function collectorStatus(profile, command) {
    const settingsFile = settingsFileFor(profile);
    if (!settingsFile) return { state: 'manual', settingsFile: null, chained: false };
    const chain = await readChain(profile.id);
    let settings;
    try { settings = await readSettings(settingsFile); }
    catch { return { state: 'unreadable', settingsFile, chained: false }; }
    const current = object(settings.statusLine);
    if (current?.command === command) return { state: 'installed', settingsFile, chained: !!chain?.previous, lastRun: await lastRun(profile.id), installedAt: chain?.installedAt ?? null };
    // Accounts sharing one settings file (Antigravity) can't both collect: report the owner instead of offering a swap.
    const owner = typeof current?.command === 'string' ? collectorAccountId(current.command) : null;
    if (owner && owner !== profile.id && (await profiles()).some((item) => item.id === owner)) return { state: 'other-account', settingsFile, chained: false, otherAccount: owner };
    try { if (!(await stat(dirname(settingsFile))).isDirectory()) throw new Error(); }
    catch { return { state: 'missing-directory', settingsFile, chained: false }; }
    return { state: chain ? 'replaced' : 'not-installed', settingsFile, chained: false, existing: !!current };
  }

  async function installCollector(id, command, still) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('Invalid account ID.');
    const profile = (await profiles()).find((item) => item.id === id);
    if (!profile) throw new Error('Account was not found.');
    const settingsFile = settingsFileFor(profile);
    if (!settingsFile) throw new Error('Set a Claude Code config directory for this account to install its collector automatically.');
    try { if (!(await stat(dirname(settingsFile))).isDirectory()) throw new Error(); }
    catch { throw new Error('The CLI settings directory was not found. Start the CLI once with this account, then try again.'); }
    const settings = await readSettings(settingsFile);
    const current = object(settings.statusLine);
    if (current?.command === command) return { id, state: 'installed' };
    // Keep the status line another tool or the user configured, and keep rendering it. When the
    // current line is another Subset collector (accounts can share one settings file), inherit
    // the line that collector itself replaced.
    const replacedId = current && typeof current.command === 'string' ? collectorAccountId(current.command) : null;
    if (replacedId && replacedId !== id && (await profiles()).some((item) => item.id === replacedId)) throw new Error('Another account\'s collector uses this CLI\'s status line. Uninstall it from that account first.');
    const previous = current && typeof current.command === 'string' && !replacedId ? current
      : (replacedId ? (await readChain(replacedId))?.previous : null) ?? (await readChain(id))?.previous ?? null;
    // The first backup holds the settings from before any collector; later installs keep it.
    try {
      const backup = await readFile(settingsFile);
      still?.();
      await writeFile(`${settingsFile}.subset-backup`, backup, { mode: 0o600, flag: 'wx' });
    }
    catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'EEXIST') throw new Error('Could not back up the CLI settings file.', { cause: error }); }
    const { command: _command, type: _type, ...rest } = current ?? {};
    // The record of the previous line comes first, so the collector always finds it. Without the
    // settings change there is no collector, so a failure puts the earlier record back.
    const recorded = await valueToReplace(chainFile(id), undefined, still);
    still?.();
    await writeChain(id, { command, settingsFile, previous, installedAt: new Date().toISOString() });
    try { await writeSettings(settingsFile, { ...settings, statusLine: { ...rest, type: 'command', command } }); }
    catch (error) {
      if (recorded) await writeChain(id, recorded).catch(() => {});
      else await rm(chainFile(id), { force: true }).catch(() => {});
      throw error;
    }
    return { id, state: 'installed' };
  }

  async function uninstallCollector(id, still) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('Invalid account ID.');
    const chain = await readChain(id);
    if (!chain) return { id, state: 'not-installed' };
    const settings = await readSettings(chain.settingsFile);
    still?.();
    // Leave settings alone when another tool has since replaced the collector.
    if (object(settings.statusLine)?.command === chain.command) {
      const next = { ...settings };
      if (chain.previous) next.statusLine = chain.previous; else delete next.statusLine;
      await writeSettings(chain.settingsFile, next);
    }
    await rm(chainFile(id), { force: true });
    return { id, state: 'not-installed' };
  }

  /**
   * Points installed collectors at the current collect command, for example after the CLI moved.
   * Only settings whose status line is still the recorded collector are changed.
   */
  async function migrateCollectors(commandFor) {
    const migrated = [];
    for (const profile of await presentProfiles()) {
      const chain = await readChain(profile.id);
      const command = commandFor(profile.id);
      if (!chain || chain.command === command) continue;
      try {
        const settings = await readSettings(chain.settingsFile);
        const current = object(settings.statusLine);
        if (current?.command !== chain.command) continue;
        await writeSettings(chain.settingsFile, { ...settings, statusLine: { ...current, command } });
        await writeChain(profile.id, { command, settingsFile: chain.settingsFile, previous: chain.previous, installedAt: chain.installedAt });
        migrated.push(profile.id);
      } catch { /* leave unreadable settings for the user to fix */ }
    }
    return migrated;
  }

  /** The status line the collector replaced, run after capture so the CLI keeps its existing display. */
  async function chainedStatusLine(id) {
    if (typeof id !== 'string' || !validId.test(id)) return null;
    return (await readChain(id))?.previous?.command ?? null;
  }

  function publicConnection(record) {
    return { id: record.id, state: record.state, error: record.error ?? null };
  }

  function session(home, onNotification, onExit) {
    const env = { ...process.env, CODEX_HOME: home };
    delete env.OPENAI_API_KEY;
    delete env.CODEX_ACCESS_TOKEN;
    const child = spawn(codexBinary, ['app-server', '--listen', 'stdio://'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const waiting = new Map();
    let nextId = 1;
    let closed = false;
    const fail = () => {
      for (const waiter of waiting.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Codex sign-in service stopped.')); }
      waiting.clear();
      if (!closed) onExit();
    };
    child.on('error', fail);
    child.on('exit', fail);
    child.stdin.on('error', fail);
    lines.on('line', (line) => {
      if (line.length > 1024 * 1024) { child.kill(); return; }
      let message;
      try { message = object(JSON.parse(line)); } catch { return; }
      if (!message) return;
      if (typeof message.id === 'number' && message.method === undefined) {
        const waiter = waiting.get(message.id);
        if (!waiter) return;
        waiting.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error('Codex sign-in request failed.'));
        else waiter.resolve(message.result);
      } else if (typeof message.method === 'string') onNotification(message);
    });
    return {
      request(method, params) {
        return new Promise((resolveRequest, reject) => {
          const id = nextId++;
          const timer = setTimeout(() => { waiting.delete(id); reject(new Error('Codex sign-in request timed out.')); }, 15000);
          waiting.set(id, { resolve: resolveRequest, reject, timer });
          child.stdin.write(`${JSON.stringify({ id, method, ...(params ? { params } : {}) })}\n`);
        });
      },
      notify(method, params = {}) { child.stdin.write(`${JSON.stringify({ method, params })}\n`); },
      close() { closed = true; lines.close(); child.kill(); },
    };
  }

  // Marks a sign-in home until its account is saved. It names the profiles file, because another
  // configuration can keep its homes in the same directory.
  const signInMarker = (home) => join(home, '.subset-sign-in.json');

  /**
   * Deletes the homes of sign-ins that a stopped server left unfinished. Call it only while no other
   * server uses this configuration. A home without this configuration's marker is never touched.
   */
  async function sweepSignIns() {
    let entries;
    try { entries = await readdir(managedRoot, { withFileTypes: true }); }
    catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
    // An unreadable configuration rejects here, before anything is deleted.
    const homes = new Set((await presentProfiles()).map((profile) => profile.codexHome));
    const swept = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^chatgpt_[0-9a-f-]{36}$/.test(entry.name) || connections.has(entry.name)) continue;
      const home = join(managedRoot, entry.name);
      let marker = null;
      try { marker = object(JSON.parse(await readFile(signInMarker(home), 'utf8'))); } catch { /* not marked */ }
      if (marker?.profilesFile !== resolve(profilesFile)) continue;
      // The server stopped after saving the account and before removing the marker.
      if (homes.has(resolve(home))) { await rm(signInMarker(home), { force: true }); continue; }
      await rm(home, { recursive: true, force: true });
      swept.push(entry.name);
    }
    return swept;
  }

  async function startLogin(rawLabel, still) {
    const label = labelOf(rawLabel);
    if (label === null) throw new Error('Enter an account name of at most 80 characters.');
    if ([...connections.values()].some((item) => item.state === 'starting' || item.state === 'pending' || item.state === 'validating')) throw new Error('Finish or cancel the current sign-in first.');
    // Only one sign-in is active at a time; earlier finished records are no longer polled.
    for (const [key, item] of connections) if (['connected', 'cancelled', 'error'].includes(item.state)) connections.delete(key);
    const id = `chatgpt_${randomUUID()}`;
    const home = join(managedRoot, id);
    const record = { id, label, home, state: 'starting', error: null, loginId: null, authUrl: null, client: null, timer: null, finalization: null };
    // Reserve the slot before any await, so a concurrent request sees this sign-in.
    connections.set(id, record);
    try {
      const existing = await presentProfiles();
      const reason = limit(existing, await keyAccounts(directory, existing, true));
      if (reason) throw new Error(reason);
    } catch (error) { connections.delete(id); throw error; }
    let notification = null;
    let finishing = false;
    const cleanup = async (message) => {
      if (['connected', 'cancelled', 'error'].includes(record.state)) return;
      record.state = 'error'; record.error = message;
      clearTimeout(record.timer); record.client?.close();
      await rm(home, { recursive: true, force: true }).catch(() => {});
    };
    const finish = async () => {
      if (!notification || !record.loginId || finishing || record.state !== 'pending') return;
      if (notification.params?.loginId !== record.loginId) return;
      finishing = true;
      if (notification.params?.success !== true) { await cleanup('ChatGPT sign-in did not finish.'); return; }
      record.state = 'validating';
      clearTimeout(record.timer);
      try {
        const result = await record.client.request('account/read', { refreshToken: false });
        if (object(result)?.account?.type !== 'chatgpt') throw new Error('The account was not signed in with ChatGPT.');
        await mutate((existing, keys) => {
          if (record.state !== 'validating') throw new Error('Sign-in was cancelled.');
          const reason = limit(existing, keys);
          if (reason) throw new Error(reason);
          if (taken(existing, keys, id) || existing.some((profile) => profile.codexHome === home || profile.snapshotFile === home)) throw new Error('Duplicate usage profile configuration.');
          return { next: [...existing, { id, label, provider: 'codex-chatgpt', codexHome: home, managed: true }], result: null };
        }, still);
        record.state = 'connected';
        clearTimeout(record.timer); record.client.close();
        await rm(signInMarker(home), { force: true }).catch(() => {});
      } catch { await cleanup('Could not finish connecting this ChatGPT account.'); }
    };
    const ensureStarting = () => {
      if (record.state !== 'starting') throw new Error('Sign-in was cancelled.');
      still?.();
    };
    try {
      await mkdir(managedRoot, { recursive: true, mode: 0o700 });
      await mkdir(home, { mode: 0o700 });
      await writeFile(signInMarker(home), `${JSON.stringify({ profilesFile: resolve(profilesFile) })}\n`, { mode: 0o600, flag: 'wx' });
      ensureStarting();
      record.client = session(home, (message) => {
        if (message.method === 'account/login/completed') { notification = message; record.finalization = finish(); }
      }, () => { void cleanup('Codex sign-in service stopped.'); });
      await record.client.request('initialize', { clientInfo: { name: 'subset_usage', title: 'Subset Usage', version: '0.0.0' } });
      ensureStarting();
      record.client.notify('initialized');
      still?.();
      const response = object(await record.client.request('account/login/start', { type: 'chatgpt', useHostedLoginSuccessPage: true, appBrand: 'chatgpt' }));
      ensureStarting();
      const url = new URL(response?.authUrl ?? '');
      if (response?.type !== 'chatgpt' || typeof response.loginId !== 'string' || url.protocol !== 'https:' || !['chatgpt.com', 'auth.openai.com'].includes(url.hostname)) throw new Error('Codex returned an unsupported sign-in flow.');
      record.loginId = response.loginId;
      record.authUrl = url.href;
      record.state = 'pending';
      record.timer = setTimeout(() => { void cleanup('ChatGPT sign-in timed out.'); }, loginTimeoutMs);
      record.finalization = finish();
      return { id, authUrl: record.authUrl, state: record.state };
    } catch {
      if (record.state === 'cancelled') {
        // Cancellation may race directory creation; remove anything created after it.
        record.client?.close();
        await rm(home, { recursive: true, force: true }).catch(() => {});
        throw new Error('Sign-in was cancelled.');
      }
      await cleanup('Could not start ChatGPT sign-in.');
      throw new Error('Could not start ChatGPT sign-in.');
    }
  }

  function connection(id) {
    const record = connections.get(id);
    if (!record) throw new Error('Sign-in was not found.');
    return publicConnection(record);
  }

  function activeConnection() {
    const record = [...connections.values()].find((item) => ['starting', 'pending', 'validating'].includes(item.state));
    return record ? { ...publicConnection(record), authUrl: record.authUrl } : null;
  }

  async function cancelLogin(id) {
    const record = connections.get(id);
    if (!record || !['starting', 'pending'].includes(record.state)) throw new Error('No active sign-in was found.');
    record.state = 'cancelled';
    clearTimeout(record.timer);
    if (record.loginId) await record.client?.request('account/login/cancel', { loginId: record.loginId }).catch(() => {});
    record.client?.close();
    await rm(record.home, { recursive: true, force: true });
    return publicConnection(record);
  }

  async function close() {
    for (const record of connections.values()) {
      clearTimeout(record.timer);
      if (record.state === 'validating') await record.finalization;
      if (['starting', 'pending'].includes(record.state)) {
        record.state = 'cancelled';
        record.client?.close();
        await rm(record.home, { recursive: true, force: true });
      }
    }
  }

  return { profiles, list, addCurrent, addProvider, candidateFor, secretsOf, keysCandidate, saveKeys, removeKeys, keysFor, sweepKeys, settled, keyStoreState,
    loginStartOffered, endLoginStartOffer, patchProfile, renameProfile, usagePreferences, canReadLocal, requireLocal, setUsagePreferences, ensureDefaultClaude, defaultClaudeConfigDir, defaultClaudeCandidate, collectorStatus, installCollector, uninstallCollector, migrateCollectors, chainedStatusLine, captureSnapshot, removeProfile, startLogin, connection, activeConnection, cancelLogin, sweepSignIns, close };
}
