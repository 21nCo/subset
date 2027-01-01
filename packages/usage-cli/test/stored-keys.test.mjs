import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { createAccounts } from '../src/accounts.mjs';
import { createKeyStore } from '../src/key-store.mjs';
import { createReader } from '../src/reads.mjs';
import { credentialsOf, keyListTaken, removedName, storedName, storedNamesIn } from '../src/stored-keys.mjs';
import { createMemoryKeyStore } from './memory-key-store.mjs';

const secret = /test-key/;
const today = () => new Date().toISOString().slice(0, 10);
// One account in each file, and one of a tool whose key is optional.
const kinds = {
  openrouter: { input: (key) => ({ provider: 'openrouter', keys: { key } }), file: 'usage-accounts.json' },
  cursor: { input: (key) => ({ provider: 'cursor', scope: 'user_test', keys: { key } }), file: 'profiles.json' },
  amp: { input: (key) => ({ provider: 'amp', keys: { key } }), file: 'profiles.json' },
};

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'subset-stored-keys-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const memory = createMemoryKeyStore(options);
  const open = (keyStore = memory) => createAccounts({ profilesFile: join(root, 'profiles.json'), snapshotRoot: join(root, 'snapshots'),
    readClaudeAuth: async () => null, keyStore });
  const json = async (name) => JSON.parse(await readFile(join(root, name), 'utf8').catch(() => 'null'));
  const named = async () => storedNamesIn([await json('profiles.json'), await json('usage-accounts.json')]);
  /** The store holds exactly what the accounts name, and no file holds a key. */
  async function settled() {
    assert.deepEqual([...memory.entries.keys()].sort(), (await named()).sort());
    assert.deepEqual((await json('usage-key-changes-profiles.json'))?.names ?? [], []);
    await clean();
  }
  async function clean() {
    for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
      if (entry.isFile()) assert.doesNotMatch(await readFile(join(entry.parentPath, entry.name), 'utf8'), secret, entry.name);
    }
  }
  return { root, memory, open, accounts: open(), json, settled, clean };
}
const setVariable = (t, name, value) => {
  t.after(() => { delete process.env[name]; });
  process.env[name] = value;
};
const profileOf = async (accounts, id) => (await accounts.profiles()).find((item) => item.id === id);
async function replaceKey(accounts, id, key) {
  const candidate = await accounts.keysCandidate(id, { keys: { key } });
  await accounts.saveKeys(id, candidate);
}

test('a queued key removal leaves the key in place if permission is withdrawn', { timeout: 20_000 }, async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { accounts, memory, settled } = await fixture(t, {
    fail(operation) {
      if (operation !== 'set' || memory.entries.size === 0) return;
      entered.resolve();
      return release.promise;
    },
  });
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-one'));
  const saving = accounts.addProvider(kinds.openrouter.input('test-key-two'));
  await entered.promise;
  let allowed = true;
  const removing = accounts.removeKeys(id, () => {
    if (!allowed) throw new Error('The browser was removed.');
  });
  allowed = false;
  release.resolve();
  await saving;
  await assert.rejects(removing, /The browser was removed/);
  assert.deepEqual([...memory.entries.values()].sort(), ['test-key-one', 'test-key-two']);
  await settled();
});

for (const [kind, { input }] of Object.entries(kinds)) {
  test(`${kind}: a pasted key is added, replaced, removed, and goes with its account`, { timeout: 20_000 }, async (t) => {
    const { accounts, memory, settled } = await fixture(t);
    const { id } = await accounts.addProvider(input(' test-key-one\n'));
    assert.deepEqual([...memory.entries.values()], ['test-key-one']);
    await settled();
    let [listed] = await accounts.list({ setup: true });
    assert.deepEqual(listed.storedKeys, { key: { since: today() } });
    assert.deepEqual(listed.credentials, {});
    assert.doesNotMatch(JSON.stringify(listed), /_STORED_|test-key/);

    const candidate = await accounts.keysCandidate(id, { keys: { key: 'test-key-two' } });
    assert.notEqual(candidate.id, id);
    assert.deepEqual([...memory.entries.values()], ['test-key-one']);
    assert.doesNotMatch(inspect(candidate, { depth: 9, showHidden: true }), secret);
    assert.deepEqual([...accounts.secretsOf(candidate).values()], ['test-key-two']);
    await accounts.saveKeys(id, candidate);
    assert.deepEqual([...memory.entries.values()], ['test-key-two']);
    await settled();
    // The account has other credentials now than the candidate was made from.
    await assert.rejects(accounts.saveKeys(id, candidate), /Another process/);

    await accounts.removeKeys(id);
    assert.equal(memory.entries.size, 0);
    await settled();
    [listed] = await accounts.list();
    assert.deepEqual(listed.storedKeys, { key: { removed: true } });
    assert.doesNotMatch(JSON.stringify(listed), /_REMOVED_/);
    // It has no key then, also where one is optional: never the sign-in of this computer in its place.
    assert.deepEqual((await accounts.keysFor(await profileOf(accounts, id))).missing, [{ slot: 'key', reason: 'removed' }]);
    await replaceKey(accounts, id, 'test-key-three');
    await settled();
    await accounts.removeProfile(id);
    assert.equal(memory.entries.size, 0);
    await settled();
  });

  test(`${kind}: whatever step a change stops at, the next start leaves one key for each account`, { timeout: 60_000 }, async (t) => {
    const actions = {
      add: (accounts) => accounts.addProvider(input('test-key-new')),
      replace: (accounts, id) => replaceKey(accounts, id, 'test-key-new'),
      removeKeys: (accounts, id) => accounts.removeKeys(id),
      remove: (accounts, id) => accounts.removeProfile(id),
    };
    for (const [action, run] of Object.entries(actions)) {
      let stops = 0;
      for (let stop = 1; ; stop++) {
        const { root, memory, open, accounts, settled } = await fixture(t);
        const id = action === 'add' ? null : (await accounts.addProvider(input('test-key-old'))).id;
        // The program ends before or after the effect of a store call: nothing after that point runs.
        const reached = Promise.withResolvers();
        let step = 0;
        const point = () => {
          if (++step !== stop) return undefined;
          reached.resolve('stopped');
          return new Promise(() => {});
        };
        const frozen = Object.fromEntries(['available', 'get', 'set', 'remove'].map((name) => [name, async (...args) => {
          await point();
          const result = await memory[name](...args);
          await point();
          return result;
        }]));
        if (await Promise.race([run(open(frozen), id).then(() => 'finished'), reached.promise]) === 'finished') { await settled(); break; }
        stops++;
        // This process is alive, so nobody else would take its lock away.
        await rm(join(root, 'usage-accounts.lock'), { recursive: true, force: true });
        const next = open();
        await next.sweepKeys();
        await settled();
        const listed = await next.profiles();
        assert.ok(listed.length <= 1);
        if (action === 'replace' || action === 'removeKeys') assert.equal(listed[0].id, id);
        for (const profile of listed) {
          const { env, missing } = await next.keysFor(profile);
          if (action === 'removeKeys' && !memory.entries.size) continue;
          assert.deepEqual(missing, []);
          assert.match(env[credentialsOf(profile).key], /^test-key-(old|new)$/);
        }
      }
      assert.ok(stops >= 2, `${action} stopped at ${stops} points`);
    }
  });

  test(`${kind}: the old key stays when the new one cannot be saved`, { timeout: 20_000 }, async (t) => {
    let refuse;
    const { root, accounts, memory, open, settled, clean } = await fixture(t, { fail: (operation) => refuse?.(operation) });
    const { id } = await accounts.addProvider(input('test-key-old'));
    for (const reason of ['locked', 'refused', 'failed']) {
      refuse = (operation) => operation === 'set' ? reason : undefined;
      const error = await replaceKey(accounts, id, 'test-key-new').catch((caught) => caught);
      assert.equal(error.code, `key_store_${reason}`);
      assert.doesNotMatch(inspect(error, { showHidden: true }), secret);
      assert.deepEqual([...memory.entries.values()], ['test-key-old']);
    }
    // The key is stored, but its account cannot be written.
    const file = join(root, kinds[kind].file);
    refuse = async (operation) => {
      if (operation !== 'set') return undefined;
      await rename(file, `${file}.kept`);
      await mkdir(file);
      return undefined;
    };
    await assert.rejects(replaceKey(accounts, id, 'test-key-new'));
    // The accounts cannot be read either, so nothing was deleted.
    assert.deepEqual([...memory.entries.values()].sort(), ['test-key-new', 'test-key-old']);
    refuse = undefined;
    await accounts.sweepKeys();
    assert.equal(memory.entries.size, 2);
    await clean();
    await rm(file, { recursive: true });
    await rename(`${file}.kept`, file);
    // The next start: until then the names of the calls that failed stay listed.
    await open().sweepKeys();
    assert.deepEqual([...memory.entries.values()], ['test-key-old']);
    await settled();
  });

  test(`${kind}: a key that cannot be deleted is reported and deleted at the next start`, { timeout: 20_000 }, async (t) => {
    let refuse = false;
    const { accounts, memory, open, settled } = await fixture(t, { fail: (operation) => refuse && operation === 'remove' ? 'locked' : undefined });
    const { id } = await accounts.addProvider(input('test-key-old'));
    refuse = true;
    await assert.rejects(replaceKey(accounts, id, 'test-key-new'),
      { message: 'The key was changed, but the old one could not be deleted. Subset tries again when it next starts.' });
    assert.equal((await accounts.keysFor(await profileOf(accounts, id))).missing.length, 0);
    await assert.rejects(accounts.removeProfile(id),
      { message: 'The account was removed, but its key could not be deleted. Subset tries again when it next starts.' });
    assert.deepEqual(await accounts.list(), []);
    assert.equal(memory.entries.size, 2);
    refuse = false;
    await open().sweepKeys();
    assert.equal(memory.entries.size, 0);
    await settled();
  });

  test(`${kind}: a key counts as removed only when the store has deleted it`, { timeout: 20_000 }, async (t) => {
    let refuse = false;
    const { accounts, memory, settled } = await fixture(t, { fail: (operation) => refuse && operation === 'remove' ? 'locked' : undefined });
    const { id } = await accounts.addProvider(input('test-key-old'));
    refuse = true;
    for (let count = 0; count < 2; count++) await assert.rejects(accounts.removeKeys(id), { code: 'key_left' });
    assert.equal(memory.entries.size, 1);
    refuse = false;
    assert.deepEqual(await accounts.removeKeys(id), { id });
    assert.equal(memory.entries.size, 0);
    await settled();
  });
}

test('another profiles file reports a shared key still awaiting deletion', async (t) => {
  let refuse = false;
  const { root, memory, accounts } = await fixture(t, { fail: (operation) => refuse && operation === 'remove' ? 'locked' : undefined });
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-old'));
  refuse = true;
  await assert.rejects(accounts.removeKeys(id), { code: 'key_left' });
  const otherProfiles = createAccounts({ profilesFile: join(root, 'work.json'), snapshotRoot: join(root, 'snapshots'), keyStore: memory });
  await assert.rejects(otherProfiles.removeKeys(id), { code: 'key_left' });
  assert.equal(memory.entries.size, 1);
  refuse = false;
  assert.deepEqual(await otherProfiles.removeKeys(id), { id });
  assert.equal(memory.entries.size, 0);
});

test('a shared key retry skips unrelated pending keys with a recorded account', async (t) => {
  const refused = new Set();
  const { root, memory, accounts } = await fixture(t, { fail: (operation, name) => operation === 'remove' && refused.has(name) ? 'locked' : undefined });
  const unrelated = await accounts.addProvider(kinds.openrouter.input('test-key-unrelated'));
  const wanted = await accounts.addProvider(kinds.openrouter.input('test-key-wanted'));
  const [otherName, wantedName] = memory.entries.keys();
  refused.add(otherName);
  refused.add(wantedName);
  for (const { id } of [unrelated, wanted]) await assert.rejects(accounts.removeKeys(id), { code: 'key_left' });
  refused.delete(wantedName);
  const second = createAccounts({ profilesFile: join(root, 'work.json'), snapshotRoot: join(root, 'snapshots'), keyStore: memory });
  assert.deepEqual(await second.removeKeys(wanted.id), { id: wanted.id });
  assert.deepEqual([...memory.entries.keys()], [otherName]);
});

test('an account name containing an old key reference does not keep it in the store', async (t) => {
  const { accounts, memory } = await fixture(t);
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-old'));
  const [name] = memory.entries.keys();
  await accounts.addProvider({ provider: 'openrouter', credentials: { key: 'WORK_OPENROUTER_KEY' }, label: 'Old ' + name });
  assert.deepEqual(await accounts.removeKeys(id), { id });
  assert.equal(memory.entries.size, 0);
});

test('two profiles files in one folder never delete the keys of each other', { timeout: 20_000 }, async (t) => {
  const { root, memory, accounts, json } = await fixture(t);
  const { id } = await accounts.addProvider(kinds.cursor.input('test-key-one'));
  const names = [...memory.entries.keys()];
  // As after a stop in the middle of a change: the key is still listed.
  await writeFile(join(root, 'usage-key-changes-profiles.json'), JSON.stringify({ schemaVersion: 1, names }));
  const second = createAccounts({ profilesFile: join(root, 'work.json'), snapshotRoot: join(root, 'snapshots'), readClaudeAuth: async () => null, keyStore: memory });
  await second.sweepKeys();
  await second.addProvider(kinds.cursor.input('test-key-two'));
  assert.deepEqual([...memory.entries.values()], ['test-key-one', 'test-key-two']);
  assert.equal((await accounts.keysFor(await profileOf(accounts, id))).missing.length, 0);
  assert.deepEqual((await json('usage-key-changes-profiles.json')).names, names);
});

test('a copy of a list is not taken for the list of another profiles file', { timeout: 20_000 }, async (t) => {
  const { root, memory, accounts } = await fixture(t);
  await accounts.addProvider(kinds.cursor.input('test-key-one'));
  const text = JSON.stringify({ schemaVersion: 1, names: [...memory.entries.keys()] });
  // As after a stop between writing the list and putting it in place, and as after a list was set aside.
  for (const copy of ['00000000-0000-4000-8000-000000000001.tmp', 'unreadable-2026-12-30T10-00-00.000Z-00000000']) await writeFile(join(root, `usage-key-changes-profiles.json.${copy}`), text);
  const second = createAccounts({ profilesFile: join(root, 'work.json'), snapshotRoot: join(root, 'snapshots'), readClaudeAuth: async () => null, keyStore: memory });
  await second.sweepKeys();
  assert.deepEqual([...memory.entries.values()], ['test-key-one']);
  // A profiles file may itself have a name like that. Its list counts.
  const left = storedName('CURSOR_API_KEY');
  memory.entries.set(left, 'test-key-left');
  await writeFile(join(root, 'usage-key-changes-work.unreadable-2026-archive.json'), JSON.stringify({ schemaVersion: 1, names: [left] }));
  await second.sweepKeys();
  assert.deepEqual([...memory.entries.values()], ['test-key-one']);
});

test('a key that could not be deleted is deleted at the next start with another profiles file of the folder', { timeout: 20_000 }, async (t) => {
  let refuse = false;
  const { root, memory, accounts, json } = await fixture(t, { fail: (operation) => refuse && operation === 'remove' ? 'locked' : undefined });
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-gone'));
  await accounts.addProvider(kinds.cursor.input('test-key-kept'));
  refuse = true;
  await assert.rejects(accounts.removeProfile(id), { code: 'key_left' });
  refuse = false;
  const { names } = await json('usage-key-changes-profiles.json');
  const second = createAccounts({ profilesFile: join(root, 'work.json'), snapshotRoot: join(root, 'snapshots'), readClaudeAuth: async () => null, keyStore: memory });
  await second.sweepKeys();
  assert.deepEqual([...memory.entries.values()], ['test-key-kept']);
  // The list stays with the program it belongs to, which can still wait for a late key.
  assert.deepEqual((await json('usage-key-changes-profiles.json')).names, names);
  await accounts.sweepKeys();
  assert.deepEqual((await json('usage-key-changes-profiles.json')).names, []);
});

test('a locked, refusing or missing store saves nothing and says why', { timeout: 20_000 }, async (t) => {
  for (const [reason, message] of [['locked', 'The key store is locked, or its window is still waiting for an answer, so the key is not saved.'],
    ['unavailable', 'This computer has no safe place where Subset can keep a key.']]) {
    const { root, accounts } = await fixture(t, { fail: () => reason });
    assert.deepEqual(await accounts.keyStoreState(), { ok: false, reason });
    for (const { input } of Object.values(kinds)) await assert.rejects(accounts.addProvider(input('test-key-one')), { message, code: `key_store_${reason}` });
    assert.deepEqual(await readdir(root), []);
  }
  const { root, open } = await fixture(t);
  const accounts = open(createKeyStore({ load: async () => { throw new Error('not installed'); } }));
  assert.deepEqual(await accounts.keyStoreState(), { ok: false, reason: 'unavailable' });
  await assert.rejects(accounts.addProvider(kinds.cursor.input('test-key-one')), { code: 'key_store_unavailable' });
  const hanging = open(createKeyStore({ timeoutMs: 20, load: async () => ({ openKeyStore: () => createMemoryKeyStore({ fail: () => new Promise(() => {}) }) }) }));
  await assert.rejects(hanging.addProvider(kinds.openrouter.input('test-key-one')), { code: 'key_store_unavailable' });
  assert.deepEqual(await readdir(root), []);
});

test('accounts that read variables never load the store', { timeout: 20_000 }, async (t) => {
  setVariable(t, 'OPENROUTER_SUBSET_TEST', 'test-key-env');
  let loads = 0;
  const { root, open } = await fixture(t);
  const accounts = open(createKeyStore({ load: async () => { loads++; throw new Error('loaded'); } }));
  await accounts.sweepKeys();
  const { id } = await accounts.addProvider({ provider: 'openrouter', credentials: { key: 'OPENROUTER_SUBSET_TEST' } });
  const other = await accounts.addProvider({ provider: 'cursor', credentials: { key: 'CURSOR_SUBSET_TEST' }, scope: 'user_test' });
  const profile = await profileOf(accounts, id);
  assert.equal((await accounts.keysFor(profile)).env, process.env);
  const seen = [];
  const reader = createReader({ keysFor: accounts.keysFor, fetch: async (_url, init) => { seen.push(init.headers.Authorization); return Response.json({}, { status: 401 }); } });
  const read = await reader.read(profile);
  assert.equal(seen[0], 'Bearer test-key-env');
  assert.match(read.errors[0].message, /Check the key and restart Subset\.$/);
  await accounts.renameProfile(id, 'Work');
  await accounts.removeKeys(id);
  assert.deepEqual((await accounts.list({ setup: true })).map(({ credentials, storedKeys }) => [credentials, storedKeys]),
    [[{ key: 'CURSOR_SUBSET_TEST' }, undefined], [{ key: 'OPENROUTER_SUBSET_TEST' }, undefined]]);
  for (const account of [id, other.id]) await accounts.removeProfile(account);
  await accounts.sweepKeys();
  assert.equal(loads, 0);
  assert.equal((await readdir(root)).includes('usage-key-changes-profiles.json'), false);
});

test('a reference, a wrong slot or a key in another field is refused', { timeout: 20_000 }, async (t) => {
  const { root, accounts, memory } = await fixture(t);
  const references = [storedName('OPENROUTER_BILLING_KEY'), removedName('CURSOR_TEAM_KEY')];
  for (const name of references) for (const input of [
    { provider: 'openrouter', credentials: { key: name } }, { provider: 'openrouter', keys: { key: name } },
    { provider: 'openrouter', label: name, credentials: { key: 'OPENROUTER_KEY' } },
    { provider: 'cursor', credentials: { key: name }, scope: 'user_test' }, { provider: 'cursor', credentialEnv: name, cursorUserId: 'user_test' },
    { provider: 'amp', credentialEnv: name },
  ]) await assert.rejects(accounts.addProvider(input), { message: 'Invalid usage account configuration.' });
  for (const input of [
    { provider: 'openrouter', keys: { other: 'test-key-one' } }, { provider: 'openrouter', keys: ['test-key-one'] }, { provider: 'openrouter', keys: 'test-key-one' },
    { provider: 'openrouter', credentials: { key: 'OPENROUTER_KEY' }, keys: { key: 'test-key-one' } },
    { provider: 'openrouter', label: 'test-key-one', keys: { key: 'test-key-one' } }, { provider: 'openrouter', scope: 'test-key-one', keys: { key: 'test-key-one' } },
    { provider: 'vercel-ai-gateway', keys: { team: 'test-key-one' } }, { provider: 'claude-code', keys: { key: 'test-key-one' } },
    { provider: 'cursor', keys: { key: 'test-key-one' } },
  ]) await assert.rejects(accounts.addProvider(input), { message: 'Invalid usage account configuration.' });
  await assert.rejects(accounts.addProvider({ provider: 'openrouter', keys: { key: 'test key' } }), { message: 'Paste the key without spaces or line breaks.' });
  await assert.rejects(accounts.addProvider({ provider: 'vercel-ai-gateway', keys: { gateway: 'test-key-one', team: 'test-key-one' } }), { message: 'Each field needs a key of its own.' });
  assert.deepEqual([memory.calls, await readdir(root)], [[], []]);

  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-one'));
  for (const input of [null, {}, { keys: {} }, { keys: { other: 'test-key-two' } }, { keys: { key: references[0] } }, { fromVariables: false },
    { fromVariables: true }, { keys: { key: 'test-key-two' }, fromVariables: true }]) {
    await assert.rejects(accounts.keysCandidate(id, input), { message: 'Invalid usage account configuration.' });
  }
  const local = await accounts.addProvider({ provider: 'devin' });
  await assert.rejects(accounts.keysCandidate(local.id, { keys: { key: 'test-key-two' } }), { message: 'Invalid usage account configuration.' });
  const candidate = await accounts.keysCandidate(id, { keys: { key: 'test-key-two' } });
  await assert.rejects(accounts.saveKeys(local.id, candidate), { message: 'Invalid usage account configuration.' });
  await assert.rejects(accounts.saveKeys(id, { ...candidate }), { message: 'Invalid usage account configuration.' });
  await assert.rejects(accounts.keysCandidate('nobody', { keys: { key: 'test-key-two' } }), { message: 'Account was not found.' });
});

test('a key copied from a variable remembers it until another key is pasted', { timeout: 20_000 }, async (t) => {
  for (const [provider, scope, variable] of [['openrouter', undefined, 'OPENROUTER_SUBSET_TEST'], ['cursor', 'user_test', 'CURSOR_SUBSET_TEST']]) {
    setVariable(t, variable, 'test-key-env');
    const { accounts, memory, settled } = await fixture(t);
    const { id } = await accounts.addProvider({ provider, credentials: { key: variable }, scope });
    await accounts.saveKeys(id, await accounts.keysCandidate(id, { fromVariables: true }));
    assert.deepEqual([...memory.entries.values()], ['test-key-env']);
    await settled();
    const shown = async () => (await accounts.list({ setup: true }))[0].storedKeys.key;
    await accounts.patchProfile(id, { label: 'Work', pinned: true });
    assert.deepEqual(await shown(), { since: today(), variable: { name: variable, same: true } });
    assert.equal((await accounts.list())[0].storedKeys.key.variable, undefined);
    process.env[variable] = 'test-key-changed';
    assert.deepEqual((await shown()).variable, { name: variable, same: false });
    await accounts.saveKeys(id, await accounts.keysCandidate(id, { fromVariables: true }));
    assert.deepEqual([...memory.entries.values()], ['test-key-changed']);
    assert.equal((await shown()).variable.same, true);
    await accounts.removeKeys(id);
    assert.deepEqual(await shown(), { removed: true, variable: { name: variable, same: false } });
    await replaceKey(accounts, id, 'test-key-pasted');
    assert.deepEqual(await shown(), { since: today() });
    assert.equal((await profileOf(accounts, id)).copiedFrom, undefined);
    await settled();
  }
});

test('a store that cannot be read leaves out the comparison and is asked once', { timeout: 20_000 }, async (t) => {
  setVariable(t, 'OPENROUTER_SUBSET_TEST', 'test-key-env');
  let refuse = false;
  const { accounts, memory } = await fixture(t, { fail: (operation) => refuse && operation === 'get' ? 'refused' : undefined });
  for (const scope of ['one', 'two']) {
    const { id } = await accounts.addProvider({ provider: 'openrouter', credentials: { key: 'OPENROUTER_SUBSET_TEST' }, scope });
    await accounts.saveKeys(id, await accounts.keysCandidate(id, { fromVariables: true }));
  }
  refuse = true;
  memory.calls.length = 0;
  assert.deepEqual((await accounts.list({ setup: true })).map(({ storedKeys }) => storedKeys.key), [{ since: today() }, { since: today() }]);
  assert.equal(memory.calls.length, 1);
});

test('without its optional key an account never becomes the double of another', { timeout: 20_000 }, async (t) => {
  const { accounts, settled } = await fixture(t);
  await accounts.addProvider({ provider: 'amp' });
  const { id } = await accounts.addProvider(kinds.amp.input('test-key-one'));
  await accounts.removeKeys(id);
  assert.deepEqual((await accounts.list()).map(({ storedKeys }) => storedKeys), [undefined, { key: { removed: true } }]);
  await settled();
});

test('a row that this version cannot read still takes its key with it', { timeout: 20_000 }, async (t) => {
  const { root, accounts, memory, settled } = await fixture(t);
  const name = storedName('OPENROUTER_BILLING_KEY');
  memory.entries.set(name, 'test-key-one');
  await writeFile(join(root, 'usage-accounts.json'), JSON.stringify({ schemaVersion: 1, accounts: [{ id: 'later', provider: 'future', credentials: { key: name } }] }));
  await accounts.removeProfile('later');
  assert.equal(memory.entries.size, 0);
  await settled();
});

// The reader, with the answers of a provider and a clock.
function clockedReader(accounts, answer, options = {}) {
  let time = Date.parse('2026-12-15T12:00:00Z');
  const sent = [];
  const fetch = async (url, init) => { sent.push(init.headers.Authorization); return answer(new URL(url).pathname); };
  return { sent, pass: () => { time += 60 * 60_000; }, reader: createReader({ now: () => time, fetch, keysFor: accounts.keysFor, ...options }) };
}
const routerAnswer = (path) => path.endsWith('/credits') ? Response.json({ data: { total_credits: 21, total_usage: 10 } })
  : path.endsWith('/key') ? Response.json({ data: { is_management_key: true } })
  : Response.json({ data: [{ date: '2026-12-04', usage: 4 }] });
const credit = (account) => account.measures?.find(({ type }) => type === 'credit')?.amount;

test('a stored key reaches only its provider, and the cache is asked before the store', { timeout: 20_000 }, async (t) => {
  const { accounts, memory } = await fixture(t);
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-one'));
  const { reader, sent, pass } = clockedReader(accounts, routerAnswer);
  const profile = await profileOf(accounts, id);
  memory.calls.length = 0;
  const account = await reader.read(profile);
  assert.deepEqual([account.state, credit(account)], ['ok', 11]);
  assert.deepEqual([...new Set(sent)], ['Bearer test-key-one']);
  await reader.read(profile);
  assert.deepEqual(memory.calls.map(([operation]) => operation), ['get']);
  pass();
  await reader.read(profile);
  assert.equal(memory.calls.length, 2);
  assert.doesNotMatch(JSON.stringify(account), /test-key|_STORED_/);
  // A check of a pasted key asks the provider with it and stores nothing.
  const candidate = await accounts.keysCandidate(id, { keys: { key: 'test-key-two' } });
  sent.length = 0;
  assert.equal((await reader.read(candidate)).state, 'ok');
  assert.deepEqual([...new Set(sent)], ['Bearer test-key-two']);
  assert.deepEqual([...memory.entries.values()], ['test-key-one']);
  // An older version knows no key store.
  assert.deepEqual([(await createReader({ env: {} }).read(profile)).errors[0].kind], ['missing_key']);
});

test('each way a needed key can be missing has its own code, and only a closed store keeps the last values', { timeout: 20_000 }, async (t) => {
  let reason;
  const { accounts, memory } = await fixture(t, { fail: (operation) => operation === 'get' ? reason : undefined });
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-one'));
  const profile = await profileOf(accounts, id);
  for (const [given, code, kept] of [['locked', 'key_store_locked', 11], ['refused', 'key_store_refused', 11],
    ['unavailable', 'key_store_unavailable', undefined], ['failed', 'key_store_failed', 11], ['gone', 'key_gone', undefined]]) {
    const { reader, sent, pass } = clockedReader(accounts, routerAnswer);
    reason = undefined;
    memory.entries.set(profile.credentials.key, 'test-key-one');
    await reader.read(profile);
    pass();
    sent.length = 0;
    if (given === 'gone') memory.entries.clear(); else reason = given;
    for (let again = 0; again < 2; again++) {
      const account = await reader.read(profile);
      assert.deepEqual([account.state, credit(account), account.nextReadAt, account.errors.map((error) => [error.code, error.kind])],
        ['unauthorized', kept, null, [[code, 'missing_key']]]);
      assert.doesNotMatch(JSON.stringify(account.errors), /restart|_STORED_/);
    }
    assert.deepEqual(sent, []);
    // It is read again as soon as the key is back.
    reason = undefined;
    memory.entries.set(profile.credentials.key, 'test-key-one');
    assert.equal((await reader.read(profile)).state, 'ok');
  }
  await accounts.removeKeys(id);
  const removed = await clockedReader(accounts, routerAnswer).reader.read(await profileOf(accounts, id));
  assert.deepEqual([removed.state, removed.errors], ['unauthorized', [{ code: 'key_removed', kind: 'missing_key', message: 'The key was removed. Paste a new one.' }]]);
});

test('an optional key that is missing leaves the rest of the account readable', { timeout: 20_000 }, async (t) => {
  let locked = '';
  const { accounts, memory } = await fixture(t, { fail: (operation, name) => operation === 'get' && locked && name.startsWith(locked) ? 'locked' : undefined });
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', scope: 'team_test', keys: { gateway: 'test-key-one', team: 'test-key-two' } });
  const profile = await profileOf(accounts, id);
  const { reader, pass } = clockedReader(accounts, (path) => path.endsWith('/credits') ? Response.json({ balance: '5' })
    : Response.json({ budgets: [{ quotaEntityId: 'team_A', name: 'Team', active: true, scopeType: 'team', scopeId: 'team_A', limitAmount: 80, currentSpend: 50, refreshPeriod: 'monthly' }] }));
  const amounts = (account) => account.measures.map(({ type, asOf }) => [type, !!asOf]);
  assert.deepEqual(amounts(await reader.read(profile)), [['credit', false], ['budget', false]]);
  pass();
  locked = 'VERCEL_TOKEN';
  const kept = await reader.read(profile);
  assert.deepEqual([kept.state, amounts(kept), kept.errors.map(({ code }) => code)], ['partial', [['credit', false], ['budget', true]], ['key_store_locked']]);
  pass();
  locked = '';
  memory.entries.delete(profile.credentials.team);
  const gone = await reader.read(profile);
  assert.deepEqual([gone.state, amounts(gone), gone.errors.map(({ code }) => code)], ['partial', [['credit', false]], ['key_gone']]);
});

test('a refused stored key is replaced on the page, not by a restart', { timeout: 20_000 }, async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const refuse = async () => Response.json({}, { status: 401 });
  globalThis.fetch = refuse;
  const { accounts } = await fixture(t);
  for (const input of [kinds.openrouter.input('test-key-one'), kinds.cursor.input('test-key-two'),
    { provider: 'factory-droid', keys: { key: 'test-key-three' } }, { provider: 'devin', keys: { key: 'test-key-four' } }]) {
    const { id } = await accounts.addProvider(input);
    const account = await clockedReader(accounts, refuse).reader.read(await profileOf(accounts, id), { localCredentials: false });
    assert.equal(account.errors[0].kind, 'key_rejected', input.provider);
    assert.match(account.errors[0].message, /Check the key and replace it here\.$/);
    assert.doesNotMatch(JSON.stringify(account), /restart|_STORED_|test-key/);
  }
});

test('Amp gets the key and never its reference, and an echo of the key is dropped', { timeout: 20_000, skip: process.platform === 'win32' }, async (t) => {
  const { root, accounts } = await fixture(t);
  await mkdir(join(root, 'bin'));
  await writeFile(join(root, 'bin', 'amp'), `#!/bin/sh
case "$(env)" in *_STORED_*) exit 3;; esac
[ "$#" = 1 ] || exit 4
printf 'Signed in as %s@example.com (x)\\n**Individual credits:** $%s remaining\\n' "$AMP_API_KEY" "\${#AMP_API_KEY}"
`, { mode: 0o700 });
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = `${join(root, 'bin')}:${path}`;
  const { id } = await accounts.addProvider(kinds.amp.input('test-key-one'));
  const account = await clockedReader(accounts, routerAnswer).reader.read(await profileOf(accounts, id), { localCredentials: false });
  assert.deepEqual([account.state, account.balances?.[0].amount, account.email], ['ok', 'test-key-one'.length, null]);
  assert.doesNotMatch(JSON.stringify(account), secret);
  assert.equal(Object.keys(process.env).some((name) => name.includes('_STORED_')), false);
});

test('a hanging store ends at the deadline of the read', { timeout: 20_000 }, async (t) => {
  let hangs = false;
  const { accounts } = await fixture(t, { fail: (operation) => hangs && operation === 'get' ? new Promise(() => {}) : undefined });
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-one'));
  const { reader, sent } = clockedReader(accounts, routerAnswer, { deadlineMs: 30 });
  hangs = true;
  const account = await reader.read(await profileOf(accounts, id));
  assert.equal(account.errors[0].code, 'read_timed_out');
  assert.deepEqual(sent, []);
});

test('a profiles file named like a list of key changes does not hide a key that waits for its deletion', { timeout: 20_000 }, async (t) => {
  let refuse = false;
  const { root, memory, accounts } = await fixture(t, { fail: (operation) => refuse && operation === 'remove' ? 'locked' : undefined });
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-old'));
  refuse = true;
  await assert.rejects(accounts.removeKeys(id), { code: 'key_left' });
  // It comes before the list with the waiting key.
  const named = join(root, 'usage-key-changes-a.json');
  const text = JSON.stringify([{ id: 'codex_one', label: 'Work', codexHome: join(root, 'codex') }]);
  await writeFile(named, text);
  const other = createAccounts({ profilesFile: join(root, 'work.json'), snapshotRoot: join(root, 'snapshots'), readClaudeAuth: async () => null, keyStore: memory });
  await assert.rejects(other.removeKeys(id), { code: 'key_left' });
  refuse = false;
  assert.deepEqual(await other.removeKeys(id), { id });
  assert.equal(memory.entries.size, 0);
  assert.equal(await readFile(named, 'utf8'), text);
});

test('a list of key changes that cannot be read is reported only after the others were looked at', { timeout: 20_000 }, async (t) => {
  let refuse = false;
  const { root, memory, accounts } = await fixture(t, { fail: (operation) => refuse && operation === 'remove' ? 'locked' : undefined });
  const { id } = await accounts.addProvider(kinds.openrouter.input('test-key-old'));
  refuse = true;
  await assert.rejects(accounts.removeKeys(id), { code: 'key_left' });
  refuse = false;
  await writeFile(join(root, 'usage-key-changes-a.json'), '{');
  const other = createAccounts({ profilesFile: join(root, 'work.json'), snapshotRoot: join(root, 'snapshots'), readClaudeAuth: async () => null, keyStore: memory });
  await assert.rejects(other.removeKeys(id), { code: 'key_left' });
  assert.equal(memory.entries.size, 0);
});

test('a team ID comes with the token of an account that has none, and only then', { timeout: 20_000 }, async (t) => {
  const { accounts, settled } = await fixture(t);
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', keys: { gateway: 'test-key-one' } });
  const team = { team: 'test-key-two' };
  for (const input of [{ keys: team, scope: 'other' }, { keys: team, scope: 1 }, { keys: team, more: true }, { fromVariables: true, scope: 'team_example' }, { scope: 'team_example' }, { keys: { gateway: 'test-key-four' }, scope: 'team_example' }]) {
    await assert.rejects(accounts.keysCandidate(id, input), { message: 'Invalid usage account configuration.' });
  }
  await accounts.saveKeys(id, await accounts.keysCandidate(id, { keys: team, scope: 'team_example' }));
  const [listed] = await accounts.list({ setup: true });
  assert.deepEqual([listed.scope, listed.storedKeys], ['team_example', { gateway: { since: today() }, team: { since: today() } }]);
  await settled();
  await assert.rejects(accounts.keysCandidate(id, { keys: team, scope: 'team_other' }), { message: 'Invalid usage account configuration.' });
  await accounts.saveKeys(id, await accounts.keysCandidate(id, { keys: { team: 'test-key-three' } }));
  assert.equal((await accounts.list())[0].scope, 'team_example');
});

test('a team ID cannot match any pasted key, even a short one in an unchecked replacement', { timeout: 20_000 }, async (t) => {
  const { accounts, json, memory } = await fixture(t);
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', keys: { gateway: 'test-key-one' } });
  const match = 'team_a';
  const unchanged = await json('usage-accounts.json');
  for (const input of [
    { scope: match, keys: { team: match } },
    { scope: match, keys: { team: 'test-key-two', gateway: ` ${match}\n` } },
    { scope: 'team_example', keys: { team: 'team_example' } },
  ]) {
    await assert.rejects(async () => accounts.saveKeys(id, await accounts.keysCandidate(id, input)),
      { message: 'Invalid usage account configuration.' });
  }
  assert.deepEqual(await json('usage-accounts.json'), unchanged);
  assert.deepEqual([...memory.entries.values()], ['test-key-one']);
});

test('a new account cannot save a short pasted key as its team ID', { timeout: 20_000 }, async (t) => {
  const { accounts, json, memory } = await fixture(t);
  const match = 'team_a';
  await assert.rejects(accounts.addProvider({ provider: 'vercel-ai-gateway', scope: match, keys: { gateway: 'test-key-one', team: match } }),
    { message: 'Invalid usage account configuration.' });
  assert.equal(await json('usage-accounts.json'), null);
  assert.equal(memory.entries.size, 0);
});

test('a new team ID cannot match a retained key or be saved while it cannot be checked', { timeout: 20_000 }, async (t) => {
  let unavailable = false;
  const { accounts, json, memory } = await fixture(t, { fail: (operation) => unavailable && operation === 'get' ? 'unavailable' : undefined });
  const match = 'team_test';
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', keys: { gateway: match } });
  const before = await json('usage-accounts.json');
  const keys = { team: 'test-key-team' };
  await assert.rejects(accounts.keysCandidate(id, { scope: match, keys }), { message: 'Invalid usage account configuration.' });
  unavailable = true;
  await assert.rejects(accounts.keysCandidate(id, { scope: 'team_example', keys }), { code: 'key_store_unavailable' });
  assert.deepEqual(await json('usage-accounts.json'), before);
  assert.deepEqual([...memory.entries.values()], [match]);
});

test('an ID that contains a retained key is refused, and a variable without a value is not contained', { timeout: 20_000 }, async (t) => {
  const { accounts, json, memory } = await fixture(t);
  const held = 'team_ab';
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', keys: { gateway: held } });
  const before = await json('usage-accounts.json');
  await assert.rejects(accounts.keysCandidate(id, { scope: `${held}cd`, keys: { team: 'test-key-team' } }), (error) => {
    assert.equal(error.message, 'Invalid usage account configuration.');
    return !error.message.includes(held);
  });
  assert.deepEqual(await json('usage-accounts.json'), before);
  assert.deepEqual([...memory.entries.values()], [held]);
  const variable = 'AI_GATEWAY_API_KEY_MADE_UP';
  t.after(() => { delete process.env[variable]; });
  const { id: other } = await accounts.addProvider({ provider: 'vercel-ai-gateway', credentials: { gateway: variable } });
  for (const value of [undefined, '', ' ']) {
    if (value === undefined) delete process.env[variable]; else process.env[variable] = value;
    assert.equal((await accounts.keysCandidate(other, { scope: 'team_example', keys: { team: 'test-key-team' } })).scope, 'team_example');
  }
});

test('an ID that contains a short pasted key is refused, for a new account and for a new key', { timeout: 20_000 }, async (t) => {
  const { accounts, json, memory } = await fixture(t);
  const short = 'team_a';
  const scope = `${short}bcd`;
  await assert.rejects(accounts.addProvider({ provider: 'vercel-ai-gateway', scope, keys: { gateway: 'test-key-one', team: short } }),
    { message: 'Invalid usage account configuration.' });
  assert.equal(await json('usage-accounts.json'), null);
  assert.equal(memory.entries.size, 0);
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', keys: { gateway: 'test-key-one' } });
  await assert.rejects(accounts.keysCandidate(id, { scope, keys: { team: short } }), { message: 'Invalid usage account configuration.' });
});

const gatewayVariable = 'AI_GATEWAY_API_KEY_MADE_UP';
const teamVariable = 'VERCEL_TOKEN_MADE_UP';
for (const [name, held, other, input] of [
  ['a typed gateway key', undefined, undefined, { keys: { gateway: 'team_ab', team: 'test-key-team' } }],
  ['a gateway key from a variable, beside a typed token', 'team_ab', undefined, { credentials: { gateway: gatewayVariable }, keys: { team: 'test-key-team' } }],
  ['a token from a variable, beside a typed gateway key', undefined, ' team_ab\n', { credentials: { team: teamVariable }, keys: { gateway: 'test-key-one' } }],
  ['a gateway key from a variable, beside another variable', 'team_ab', 'test-key-team', { credentials: { gateway: gatewayVariable, team: teamVariable } }],
  ['a token from a variable, beside another variable', 'test-key-one', 'team_ab', { credentials: { gateway: gatewayVariable, team: teamVariable } }],
]) test(`a new account is refused when its ID contains ${name}`, { timeout: 20_000 }, async (t) => {
  const { accounts, json, memory } = await fixture(t);
  if (held) setVariable(t, gatewayVariable, held);
  if (other) setVariable(t, teamVariable, other);
  const added = { provider: 'vercel-ai-gateway', scope: 'team_abcd', ...input };
  const refused = (error) => {
    assert.equal(error.message, 'Invalid usage account configuration.');
    return !error.message.includes('team_ab');
  };
  // The dashboard asks the provider only with what this returns.
  assert.throws(() => accounts.candidateFor(added), refused);
  await assert.rejects(accounts.addProvider(added), refused);
  assert.equal(await json('usage-accounts.json'), null);
  assert.equal(memory.entries.size, 0);
});

test('a new Cursor account is refused when its user ID contains the key from its variable', { timeout: 20_000 }, async (t) => {
  const { accounts, json } = await fixture(t);
  const variable = 'CURSOR_KEY_MADE_UP';
  setVariable(t, variable, 'user_te');
  for (const input of [{ credentialEnv: variable, cursorUserId: 'user_test' }, { credentials: { key: variable }, scope: 'user_test' }]) {
    await assert.rejects(accounts.addProvider({ provider: 'cursor', ...input }), { message: 'Invalid usage account configuration.' });
  }
  assert.equal(await json('profiles.json'), null);
});

test('a variable without a value is not contained in the ID of a new account', { timeout: 20_000 }, async (t) => {
  for (const value of [undefined, '', ' ']) {
    const { accounts } = await fixture(t);
    if (value !== undefined) setVariable(t, gatewayVariable, value);
    for (const input of [{ credentials: { gateway: gatewayVariable }, keys: { team: 'test-key-team' } }, { credentials: { gateway: gatewayVariable, team: teamVariable } }]) {
      assert.equal(accounts.candidateFor({ provider: 'vercel-ai-gateway', scope: 'team_abcd', ...input }).scope, 'team_abcd');
    }
  }
});

test('a new account with the same key in two variables is refused at once', { timeout: 20_000 }, async (t) => {
  const { accounts, json } = await fixture(t);
  setVariable(t, gatewayVariable, 'test-key-one');
  setVariable(t, teamVariable, ' test-key-one ');
  await assert.rejects(accounts.addProvider({ provider: 'vercel-ai-gateway', scope: 'team_abcd', credentials: { gateway: gatewayVariable, team: teamVariable } }),
    { message: 'Each field needs a key of its own.' });
  assert.equal(await json('usage-accounts.json'), null);
});

test('a key change is refused when the ID the account already has contains a key it keeps', { timeout: 20_000 }, async (t) => {
  const { accounts, json, memory } = await fixture(t);
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', scope: 'team_abcd', credentials: { gateway: gatewayVariable, team: teamVariable } });
  const before = await json('usage-accounts.json');
  setVariable(t, gatewayVariable, 'team_ab');
  await assert.rejects(accounts.keysCandidate(id, { keys: { team: 'test-key-team' } }), { message: 'Invalid usage account configuration.' });
  assert.deepEqual(await json('usage-accounts.json'), before);
  assert.equal(memory.entries.size, 0);
});

for (const scope of ['team_example', undefined]) test(`an ID that an account got after the check is not replaced (sent: ${scope})`, { timeout: 20_000 }, async (t) => {
  const { root, accounts, json, memory } = await fixture(t);
  const { id } = await accounts.addProvider({ provider: 'vercel-ai-gateway', keys: { gateway: 'test-key-one' } });
  const candidate = await accounts.keysCandidate(id, scope ? { keys: { team: 'test-key-two' }, scope } : { keys: { gateway: 'test-key-two' } });
  const file = await json('usage-accounts.json');
  file.accounts[0].scope = 'team_other';
  await writeFile(join(root, 'usage-accounts.json'), JSON.stringify(file));
  await assert.rejects(accounts.saveKeys(id, candidate), /Another process is updating/);
  assert.equal((await json('usage-accounts.json')).accounts[0].scope, 'team_other');
  assert.equal(memory.entries.size, 1);
});

test('a file that only has the name of the list of key changes is left alone', async (t) => {
  const { root, open, memory } = await fixture(t);
  // The profiles file of another dashboard of this folder.
  const name = 'usage-key-changes-profiles.json';
  const text = JSON.stringify([{ id: 'codex_one', label: 'Work', codexHome: join(root, 'codex') }]);
  await writeFile(join(root, name), text);
  const said = t.mock.method(process.stderr, 'write', () => true);
  const accounts = open();
  await accounts.sweepKeys();
  await assert.rejects(accounts.addProvider(kinds.openrouter.input('test-key-one')), { message: keyListTaken });
  assert.match(said.mock.calls.map(({ arguments: [line] }) => line).join(''), new RegExp(`${name} is not a list of key changes and was left as it is`));
  said.mock.restore();
  assert.equal(await readFile(join(root, name), 'utf8'), text);
  assert.deepEqual((await readdir(root)).filter((entry) => entry.startsWith('usage-key-changes-')), [name]);
  assert.equal(memory.entries.size, 0);
  // Without a key of its own an account is still added.
  setVariable(t, 'OPENROUTER_TEST_KEY', 'test-key-two');
  await accounts.addProvider({ provider: 'openrouter', credentials: { key: 'OPENROUTER_TEST_KEY' } });
});
