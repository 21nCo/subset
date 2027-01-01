// Keys that stand in the system's key store. The account files hold only a reference: a name with the form of a
// variable that is never set, so an older version reads such an account as "variable not set".
import { randomBytes } from 'node:crypto';
import { reasonOf } from './key-store.mjs';
import { isRecord, readStateFile, writeStateFile } from '@subset.dev/local-access/state-files';

export const pasteKey = 'Paste the key without spaces or line breaks.';
export const keyTooLong = 'Windows keeps keys of at most 1,280 characters, and this one is longer. Put it in a variable instead.';
export const oneKeyEach = 'Each field needs a key of its own.';
export const accountKeyLeft = 'The account was removed, but its key could not be deleted. Subset tries again when it next starts.';
export const oldKeyLeft = 'The key was changed, but the old one could not be deleted. Subset tries again when it next starts.';
export const keyStoreUnavailable = 'This computer has no safe place where Subset can keep a key.';
export const keyStoreLocked = 'The key store is locked, or its window is still waiting for an answer, so the key is not saved.';
export const keyStoreRefused = 'The key store refused access or could not show its window, so the key is not saved.';
export const keyStoreFailed = 'The key could not be saved. The key store may be locked, the password may have been wrong, or access was not allowed. Unlock it and try again.';
export const keyListTaken = 'Keys can’t be changed now: the file “usage-key-changes-….json” in the folder of your accounts holds something else. Rename it and try again. The terminal shows its full name.';
/** Every message above, for the list of errors that may reach the page. */
export const keyMessages = [pasteKey, keyTooLong, oneKeyEach, accountKeyLeft, oldKeyLeft, keyStoreUnavailable, keyStoreLocked, keyStoreRefused, keyStoreFailed, keyListTaken];

const notSaved = { unavailable: keyStoreUnavailable, locked: keyStoreLocked, refused: keyStoreRefused, failed: keyStoreFailed };
/** The change itself is saved; only a key is left behind. */
export const keyLeft = (message) => Object.assign(new Error(message), { code: 'key_left' });
export const storeError = (reason) => Object.assign(new Error(notSaved[reason]), { code: `key_store_${reason}` });

const random = () => randomBytes(16).toString('hex').toUpperCase();
export const storedName = (suggestedEnv, now = new Date()) =>
  `${suggestedEnv}_STORED_${new Date(now).toISOString().slice(0, 10).replaceAll('-', '')}_${random()}`;
export const removedName = (suggestedEnv) => `${suggestedEnv}_REMOVED_${random()}`;

const storedForm = /^[A-Za-z_][A-Za-z0-9_]*_STORED_(\d{4})(\d{2})(\d{2})_[0-9A-F]{32}$/;
const removedForm = /^[A-Za-z_][A-Za-z0-9_]*_REMOVED_[0-9A-F]{32}$/;
/** @returns {'stored' | 'removed' | 'variable'} */
export const keyKind = (name) => typeof name !== 'string' ? 'variable'
  : storedForm.test(name) ? 'stored' : removedForm.test(name) ? 'removed' : 'variable';
/** The day a key was saved, such as '2026-12-30', or null for any other name. */
export const storedSince = (name) => storedForm.exec(name)?.slice(1).join('-') ?? null;

/** The names an account gives for its keys, by slot, from a row of either file. */
export const credentialsOf = (profile) => profile.credentials ?? (profile.credentialEnv ? { key: profile.credentialEnv } : {});
/** The slots of an account whose key does not come from a variable. */
export const referencesOf = (profile) => Object.entries(credentialsOf(profile)).filter(([, name]) => keyKind(name) !== 'variable');

/** Every reference anywhere in a value. A row that Subset cannot read may still name a key. */
export function namesIn(value) {
  const names = new Set();
  JSON.stringify(value, (_, item) => {
    if (keyKind(item) !== 'variable') names.add(item);
    return item;
  });
  return [...names];
}
export const storedNamesIn = (value) => namesIn(value).filter((name) => keyKind(name) === 'stored');

/** The variables that keys were copied from, as a row says. */
export function copiedOf(item) {
  if (!isRecord(item?.copiedFrom)) return {};
  const from = Object.entries(item.copiedFrom)
    .filter(([, name]) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) && keyKind(name) === 'variable');
  return from.length ? { copiedFrom: Object.fromEntries(from) } : {};
}

export const isKey = (value) => typeof value === 'string' && /^[\x21-\x7e]{1,2048}$/.test(value);
export function cleanKey(value, platform = process.platform) {
  const key = typeof value === 'string' && /^[ \r\n]*([\x21-\x7e]{1,2048})[ \r\n]*$/.exec(value)?.[1];
  if (!key) throw new Error(pasteKey);
  if (platform === 'win32' && key.length > 1280) throw new Error(keyTooLong);
  return key;
}

/**
 * Changes keys and accounts together. `file` lists the references a change is about, so that whatever a stopped
 * program leaves behind is found: a listed key that no account names is deleted. Every function here except
 * `waiting` needs the account lock.
 * @param {{ file: string, accountFiles: Array<[file: string, isValid: (value: any) => boolean]>, keyStore: any }} options
 */
export function createKeyChanges({ file, accountFiles, keyStore }) {
  const valid = (value) => isRecord(value) && value.schemaVersion === 1 && Array.isArray(value.names)
    && value.names.every((name) => keyKind(name) === 'stored');
  /** Names of this run whose key can still arrive after it was deleted. */
  const late = new Set();
  const write = (names, owners) => writeStateFile(file, `${JSON.stringify({ schemaVersion: 1, names,
    owners: Object.fromEntries(names.filter((name) => Object.hasOwn(owners, name)).map((name) => [name, owners[name]])) }, null, 2)}\n`);
  /** A profiles file can have the name of a list. It is a list of accounts, so no key waits in it. */
  async function listed() {
    const read = await readStateFile(file, (value) => valid(value) || Array.isArray(value));
    return read.state === 'ok' && !Array.isArray(read.value) ? read.value : ['ok', 'missing'].includes(read.state) ? { names: [] } : null;
  }

  /** References in the account files, or null when one of the files cannot be read. */
  async function accountReferences() {
    const references = new Set();
    for (const [accountFile, isValid] of accountFiles) {
      const read = await readStateFile(accountFile, isValid);
      if (read.state === 'ok') {
        const rows = Array.isArray(read.value) ? read.value : read.value.accounts;
        for (const name of storedNamesIn(rows.map((row) => isRecord(row) ? { ...row, label: undefined } : row))) references.add(name);
      } else if (read.state !== 'missing') return null;
    }
    return references;
  }

  /**
   * Deletes the listed keys that no account names. Only a failed `still` check throws. `keepList` leaves the list to the program it belongs to.
   * @returns {Promise<string[] | null>} the names whose key may still be there, or null when that is not known
   */
  async function sweep({ keepList = false, still, account } = {}) {
    const entry = await listed();
    if (!entry) return null;
    const owners = isRecord(entry.owners) ? entry.owners : {};
    // Legacy journals have no owners. Keep checking their entries conservatively.
    const names = entry.names.filter((name) => !account || !Object.hasOwn(owners, name) || owners[name] === account);
    if (!names.length) return [];
    const references = await accountReferences();
    if (references === null) return names;
    still?.();
    const left = [];
    let down = false;
    for (const name of names) {
      if (references.has(name)) continue;
      if (!down) {
        try { await keyStore.remove(name, still); continue; }
        // A store that is locked or refuses would ask the person again for each key.
        catch (error) { down = reasonOf(error) !== 'failed'; }
      }
      left.push(name);
    }
    const keep = entry.names.filter((name) => !names.includes(name) || left.includes(name) || late.has(name));
    // Names that stay by mistake are looked at again next time.
    if (!keepList && keep.length !== entry.names.length) await write(keep, owners).catch(() => {});
    return left;
  }

  /**
   * @param {{ fresh?: Map<string, string>, old?: string[], account?: string, left: string, save: () => Promise<void>, still?: () => void }} change
   * `fresh`: keys to store. `old`: references the saved accounts no longer name. `left`: the message when an old key stays.
   * `still` throws when whoever asked may not change anything any more. It is asked again when the key store's turn has come,
   * because the calls before it can take minutes: the last thing before the first key is stored.
   */
  async function change({ fresh = new Map(), old = [], account, left: message, save, still }) {
    if (fresh.size) {
      const state = await keyStore.available().catch((error) => ({ ok: false, reason: reasonOf(error) }));
      if (!state.ok) throw storeError(reasonOf(state));
    }
    await sweep();
    // Another program's file, or somebody's accounts, can have the name of this list. It is never moved for that.
    const read = await readStateFile(file, valid);
    if (read.state === 'failed') throw read.error;
    if (read.state === 'unreadable') {
      process.stderr.write(`${file} is not a list of key changes and was left as it is. Rename it to change keys here.\n`);
      throw new Error(keyListTaken);
    }
    const names = read.state === 'ok' ? read.value.names : [];
    const owners = isRecord(read.value?.owners) ? read.value.owners : {};
    const pending = account ? { ...owners, ...Object.fromEntries(old.map((name) => [name, account])) } : owners;
    await write([...new Set([...names, ...old, ...fresh.keys()])], pending);
    let stored = false;
    let ended;
    // The store hides every error but its own reasons, so this one is kept here.
    const asked = () => {
      try { still?.(); }
      catch (error) { ended = { error }; throw error; }
    };
    try {
      asked();
      for (const [name, key] of fresh) { await keyStore.set(name, key, stored ? undefined : asked); stored = true; }
    } catch (error) {
      if (ended) { await write(names, owners).catch(() => {}); throw ended.error; }
      const reason = reasonOf(error);
      // A call that ran out of time may still finish, so its names stay listed until the next start.
      // After a plain refusal there is nothing to delete, and no reason to ask the person again.
      if (stored || reason === 'failed') {
        for (const name of fresh.keys()) late.add(name);
        await sweep();
      }
      throw storeError(reason);
    }
    try { await save(); }
    catch (error) { await sweep(); throw error; }
    const left = await sweep({ account });
    if (old.length && (!left || old.some((name) => left.includes(name)))) throw keyLeft(message);
  }

  return { change, sweep, waiting: async () => !!(await listed())?.names.length };
}
