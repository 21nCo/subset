import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { KeyStoreError, askOnce, createKeyStore } from '../src/key-store.mjs';
import { cleanKey, copiedOf, createKeyChanges, keyKind, namesIn, removedName, storedName, storedSince } from '../src/stored-keys.mjs';
import { createMemoryKeyStore } from './memory-key-store.mjs';

const never = () => new Promise(() => {});
const adapted = (memory, options = {}) => createKeyStore({ load: async () => ({ openKeyStore: () => memory }), ...options });
const reason = (expected) => (error) => error instanceof KeyStoreError && error.reason === expected;

test('the library is loaded on the first call and opened once', { timeout: 5_000 }, async () => {
  let loads = 0;
  const opened = [];
  const memory = createMemoryKeyStore();
  const store = createKeyStore({ timeoutMs: 1234, load: async () => { loads++; return { openKeyStore: (options) => { opened.push(options); return memory; } }; } });
  assert.equal(loads, 0);
  assert.deepEqual(await store.available(), { ok: true });
  await store.set('NAME', 'test-key-one');
  assert.equal(await store.get('NAME'), 'test-key-one');
  assert.equal(await store.get('OTHER'), null);
  assert.equal(await store.remove('NAME'), true);
  assert.equal(await store.remove('NAME'), false);
  assert.equal(loads, 1);
  assert.deepEqual(opened, [{ service: 'Subset Usage', timeoutMs: 1234 }]);
});

test('a missing library is an unavailable store, and is tried again', { timeout: 5_000 }, async () => {
  for (const load of [async () => { throw new Error('Cannot find test-key-one'); }, async () => ({})]) {
    const store = createKeyStore({ load });
    assert.deepEqual(await store.available(), { ok: false, reason: 'unavailable' });
    await assert.rejects(store.get('NAME'), reason('unavailable'));
    await assert.rejects(store.set('NAME', 'test-key-one'), reason('unavailable'));
  }
  let there = false;
  const later = createKeyStore({ load: async () => { if (!there) throw new Error('missing'); return { openKeyStore: () => createMemoryKeyStore() }; } });
  assert.equal((await later.available()).ok, false);
  there = true;
  assert.equal((await later.available()).ok, true);
});

test('errors carry the reason and nothing the library said', { timeout: 5_000 }, async () => {
  for (const given of ['unavailable', 'locked', 'refused', 'failed', 'something new']) {
    const store = adapted(createMemoryKeyStore({ fail: () => given }));
    const expected = given === 'something new' ? 'failed' : given;
    const error = await store.set('NAME', 'test-key-one').catch((caught) => caught);
    assert.ok(reason(expected)(error), given);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(inspect(error, { showHidden: true }), /test-key-one|memory store/);
    assert.deepEqual(await store.available(), { ok: false, reason: given === 'locked' ? 'locked' : 'unavailable' });
  }
  await assert.rejects(adapted({ get: async () => 7 }).get('NAME'), reason('failed'));
});

test('a hanging library ends in time, and the next call still gets its turn', { timeout: 5_000 }, async () => {
  await assert.rejects(createKeyStore({ load: never, timeoutMs: 20 }).get('NAME'), reason('failed'));
  let hangs = true;
  const store = adapted(createMemoryKeyStore({ entries: new Map([['NAME', 'test-key-one']]), fail: () => hangs ? never() : undefined }), { timeoutMs: 20 });
  const first = store.get('NAME');
  await assert.rejects(first, reason('failed'));
  hangs = false;
  assert.equal(await store.get('NAME'), 'test-key-one');
});

test('a removal whose store opens after the deadline never runs', { timeout: 5_000 }, async () => {
  const memory = createMemoryKeyStore({ entries: new Map([['NAME', 'test-key-one']]) });
  const pending = Promise.withResolvers();
  const store = createKeyStore({ timeoutMs: 20, load: async () => ({ openKeyStore: () => pending.promise }) });
  await assert.rejects(store.remove('NAME'), reason('failed'));
  pending.resolve(memory);
  assert.equal(await store.get('NAME'), 'test-key-one');
});

test('queued key removal checks permission after the store opens', { timeout: 5_000 }, async () => {
  const memory = createMemoryKeyStore({ entries: new Map([['NAME', 'test-key-one']]) });
  const pending = Promise.withResolvers();
  const store = createKeyStore({ load: async () => ({ openKeyStore: () => pending.promise }) });
  const queued = store.remove('NAME', () => { throw new Error('Permission was withdrawn.'); });
  pending.resolve(memory);
  await assert.rejects(queued, reason('failed'));
  assert.equal(await store.get('NAME'), 'test-key-one');
});

test('calls run one after the other', { timeout: 5_000 }, async () => {
  let active = 0;
  let most = 0;
  const store = adapted({ async get() { most = Math.max(most, ++active); await new Promise((done) => setTimeout(done, 5)); active--; return null; } });
  await Promise.all([store.get('A'), store.get('B'), store.get('C')]);
  assert.equal(most, 1);
});

test('references are told apart from variables, are new each time and say their day', () => {
  const now = new Date('2026-12-30T23:59:00Z');
  const name = storedName('CURSOR_TEAM_KEY', now);
  assert.match(name, /^CURSOR_TEAM_KEY_STORED_20261230_[0-9A-F]{32}$/);
  assert.notEqual(storedName('CURSOR_TEAM_KEY', now), name);
  assert.equal(storedSince(name), '2026-12-30');
  const removed = removedName('CURSOR_TEAM_KEY');
  assert.match(removed, /^CURSOR_TEAM_KEY_REMOVED_[0-9A-F]{32}$/);
  assert.equal(storedSince(removed), null);
  assert.deepEqual([name, removed, 'CURSOR_TEAM_KEY', 'CURSOR_STORED_KEY', undefined, 7].map(keyKind),
    ['stored', 'removed', 'variable', 'variable', 'variable', 'variable']);
  assert.deepEqual(namesIn({ a: [{ b: name }], c: removed, d: 'CURSOR_TEAM_KEY' }), [name, removed]);
  assert.deepEqual(copiedOf({ copiedFrom: { key: 'CURSOR_KEY', other: name, bad: 'no name', worse: 1 } }), { copiedFrom: { key: 'CURSOR_KEY' } });
  assert.deepEqual([copiedOf({ copiedFrom: { key: name } }), copiedOf({ copiedFrom: 'CURSOR_KEY' }), copiedOf(null)], [{}, {}, {}]);
});

test('a pasted key loses the spaces and line ends around it and nothing else', () => {
  assert.equal(cleanKey(' \r\n test-key-one \n'), 'test-key-one');
  assert.equal(cleanKey('k'.repeat(2048), 'darwin').length, 2048);
  assert.equal(cleanKey('k'.repeat(1280), 'win32').length, 1280);
  assert.throws(() => cleanKey('k'.repeat(1281), 'win32'), { message: /^Windows keeps keys of at most 1,280 characters/ });
  for (const value of ['', ' ', 'test key', 'test\nkey', 'test\tkey', 'test-kéy', 'k'.repeat(2049), undefined, null, 7, ['test-key-one']]) {
    assert.throws(() => cleanKey(value), { message: 'Paste the key without spaces or line breaks.' });
  }
});

// The order against a crash, with one plain file for the accounts. stored-keys.test.mjs goes through the real ones.
async function changesFixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'subset-key-changes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'usage-key-changes.json');
  const accountFile = join(root, 'accounts.json');
  const memory = createMemoryKeyStore(options);
  const open = () => createKeyChanges({ file, keyStore: memory, accountFiles: [[accountFile, Array.isArray], [join(root, 'missing.json'), Array.isArray]] });
  const changes = open();
  const save = (rows) => () => writeFile(accountFile, JSON.stringify(rows));
  const listed = async () => JSON.parse(await readFile(file, 'utf8')).names;
  return { root, file, accountFile, memory, open, changes, save, listed };
}
const [first, second] = [storedName('CURSOR_TEAM_KEY'), storedName('CURSOR_TEAM_KEY')];

test('add, replace and remove leave exactly the keys that accounts name', { timeout: 5_000 }, async (t) => {
  const { changes, memory, save, listed, file } = await changesFixture(t);
  await changes.change({ fresh: new Map([[first, 'test-key-one']]), save: save([first]) });
  assert.deepEqual([...memory.entries], [[first, 'test-key-one']]);
  await changes.change({ fresh: new Map([[second, 'test-key-two']]), old: [first], left: 'left', save: save([second]) });
  assert.deepEqual([...memory.entries], [[second, 'test-key-two']]);
  assert.doesNotMatch(await readFile(file, 'utf8'), /test-key/);
  await changes.change({ old: [second], left: 'left', save: save([]) });
  assert.equal(memory.entries.size, 0);
  assert.deepEqual(await listed(), []);
  assert.equal(await changes.waiting(), false);
});

test('a store that is not usable is refused before anything is written', { timeout: 5_000 }, async (t) => {
  for (const [given, code] of [['locked', 'key_store_locked'], ['unavailable', 'key_store_unavailable']]) {
    const { changes, root } = await changesFixture(t, { fail: () => given });
    await assert.rejects(changes.change({ fresh: new Map([[first, 'test-key-one']]), save: () => assert.fail('saved') }), { code });
    assert.deepEqual(await readdir(root), []);
  }
});

test('whether a key may be stored is asked again when the turn of the key store has come', { timeout: 5_000 }, async (t) => {
  let allowed = true;
  let earlier;
  // Another call stands before this one in the line, and the browser is removed while that one waits.
  const { file, memory, listed, accountFile } = await changesFixture(t, { entries: new Map([[second, 'test-key-two']]),
    fail: (operation) => { if (operation === 'get') allowed = false; return operation === 'remove' ? 'locked' : undefined; } });
  const store = createKeyStore({ load: async () => ({ openKeyStore: async () => memory }) });
  const changes = createKeyChanges({ file, keyStore: store, accountFiles: [[accountFile, Array.isArray]] });
  await writeFile(file, JSON.stringify({ schemaVersion: 1, names: [second] }));
  const still = () => {
    if (!allowed) throw new Error('The browser was removed.');
    earlier ??= store.get(second);
  };
  await assert.rejects(changes.change({ fresh: new Map([[first, 'test-key-one']]), save: () => assert.fail('saved'), still }), { message: 'The browser was removed.' });
  assert.equal(await earlier, 'test-key-two');
  assert.deepEqual([...memory.entries.keys()], [second]);
  assert.equal(memory.calls.some(([operation]) => operation === 'set'), false);
  assert.deepEqual(await listed(), [second]);
});

test('after a plain refusal the person is not asked again, and a doubtful write stays listed until the next start', { timeout: 5_000 }, async (t) => {
  for (const [given, removals] of [['refused', 0], ['failed', 1]]) {
    const { open, changes, memory, listed } = await changesFixture(t, { fail: (operation) => operation === 'set' ? given : undefined });
    await assert.rejects(changes.change({ fresh: new Map([[first, 'test-key-one']]), save: () => assert.fail('saved') }), { code: `key_store_${given}` });
    assert.equal(memory.calls.filter(([operation]) => operation === 'remove').length, removals);
    // The call may still finish after its time was over.
    assert.deepEqual(await listed(), [first]);
    memory.entries.set(first, 'test-key-one');
    await changes.sweep();
    assert.equal(memory.entries.size, 0);
    assert.deepEqual(await listed(), given === 'failed' ? [first] : []);
    // The late key can arrive after that look, too.
    memory.entries.set(first, 'test-key-one');
    await open().sweep();
    assert.equal(memory.entries.size, given === 'failed' ? 0 : 1);
    assert.deepEqual(await listed(), []);
  }
});

test('a refused key is not asked for again until someone asks for it, and the others are read', { timeout: 5_000 }, async () => {
  for (const [given, platform, asked] of [['refused', 'linux', 1], ['failed', 'darwin', 1], ['failed', 'linux', 2], ['locked', 'darwin', 2]]) {
    const memory = createMemoryKeyStore({ entries: new Map([[first, 'test-key-one'], [second, 'test-key-two']]), fail: (operation, name) => name === first ? given : undefined });
    const store = askOnce(memory, platform);
    for (let count = 0; count < 2; count++) await assert.rejects(store.get(first), (error) => error.reason === given);
    assert.equal(memory.calls.length, asked, `${given} on ${platform}`);
    assert.equal(await store.get(second), 'test-key-two');
    store.forget();
    await assert.rejects(store.get(first));
    assert.equal(memory.calls.length, asked + 2);
  }
});

test('nothing is deleted while a file with accounts cannot be read', { timeout: 5_000 }, async (t) => {
  const { changes, memory, accountFile, file, listed } = await changesFixture(t, { entries: new Map([[first, 'test-key-one']]) });
  await writeFile(file, JSON.stringify({ schemaVersion: 1, names: [first] }));
  for (const content of ['[', '{}']) {
    await writeFile(accountFile, content);
    assert.deepEqual(await changes.sweep(), [first]);
    assert.deepEqual([memory.entries.size, memory.calls.length, await listed()], [1, 0, [first]]);
  }
  await writeFile(accountFile, '[]');
  assert.deepEqual(await changes.sweep(), []);
  assert.equal(memory.entries.size, 0);
});

test('a list with a name of another form is never followed', { timeout: 5_000 }, async (t) => {
  const { changes, memory, file } = await changesFixture(t, { entries: new Map([['OTHER', 'test-key-one']]) });
  await writeFile(file, JSON.stringify({ schemaVersion: 1, names: ['OTHER'] }));
  assert.equal(await changes.sweep(), null);
  assert.equal(await changes.waiting(), false);
  assert.deepEqual([memory.entries.size, memory.calls.length], [1, 0]);
});

test('one key that cannot be deleted does not hold up the others, but a locked store is asked once', { timeout: 5_000 }, async (t) => {
  for (const [given, left] of [['failed', [first]], ['locked', [first, second]]]) {
    const { changes, memory, file, listed } = await changesFixture(t, { entries: new Map([[first, 'test-key-one'], [second, 'test-key-two']]),
      fail: (operation, name) => name === first ? given : undefined });
    await writeFile(file, JSON.stringify({ schemaVersion: 1, names: [first, second] }));
    assert.deepEqual(await changes.sweep(), left);
    assert.deepEqual(await listed(), left);
    assert.deepEqual([...memory.entries.keys()], left);
  }
});
