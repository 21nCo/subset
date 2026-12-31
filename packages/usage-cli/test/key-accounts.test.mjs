import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { registry } from '@subset.dev/usage-core/providers/registry';
import { createAccounts } from '../src/accounts.mjs';
import { withAccountLock } from '../src/key-accounts.mjs';
import { createReader } from '../src/reads.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'subset-keys-'));
  const profilesFile = join(root, 'profiles.json');
  const file = join(root, 'usage-accounts.json');
  const accounts = createAccounts({ profilesFile, snapshotRoot: join(root, 'snapshots'), readClaudeAuth: async () => ({ loggedIn: true }) });
  t.after(async () => { await accounts.close(); await rm(root, { recursive: true, force: true }); });
  const store = (rows) => writeFile(file, JSON.stringify({ schemaVersion: 1, accounts: rows }));
  const stored = async () => JSON.parse(await readFile(file, 'utf8')).accounts;
  return { root, profilesFile, file, accounts, store, stored };
}
const router = (key = 'OPENROUTER_KEY') => ({ provider: 'openrouter', credentials: { key } });

test('key accounts keep independent variables and scopes without rewriting legacy settings', async (t) => {
  const { root, profilesFile, file, accounts, stored } = await fixture(t);
  const original = JSON.stringify([{ id: 'old', codexHome: join(root, 'home') }]);
  await writeFile(profilesFile, original);
  const first = await accounts.addProvider(router());
  const other = await accounts.addProvider(router('WORK_OPENROUTER_KEY'));
  const scoped = await accounts.addProvider({ ...router(), scope: 'work' });
  assert.equal(new Set([first.id, other.id, scoped.id]).size, 3);
  assert.deepEqual(await stored(), [
    { ...first, ...router() }, { ...other, ...router('WORK_OPENROUTER_KEY') }, { ...scoped, ...router(), scope: 'work' },
  ]);
  assert.equal((await stat(file)).mode & 0o077, 0);
  assert.equal(await readFile(profilesFile, 'utf8'), original);
  await assert.rejects(accounts.addProvider({ ...router(), label: 'Different' }), /Duplicate/);
  await assert.rejects(accounts.addProvider({ ...router(), scope: 'work' }), /Duplicate/);
  await accounts.renameProfile(first.id, 'Work');
  assert.equal((await accounts.profiles()).find((item) => item.id === first.id).label, 'Work');
  for (const { id } of [first, other, scoped]) await accounts.removeProfile(id);
  assert.deepEqual(await stored(), []);
  assert.equal(await readFile(profilesFile, 'utf8'), original);
});

test('only declared fields and the right slot, words and scope work at setup', async (t) => {
  const { accounts, file } = await fixture(t);
  for (const { info } of Object.values(registry)) {
    for (const { slot } of info.credentials) {
      const credentials = Object.fromEntries(info.credentials.map((field) => [field.slot, field.suggestedEnv]));
      credentials[slot] = 'GITHUB_TOKEN';
      const scope = { cursor: 'user_test', xai: 'team', railway: 'work', vercel: 'team_test' }[info.id];
      await assert.rejects(accounts.addProvider({ provider: info.id, credentials, scope }), /Invalid usage account/);
    }
  }
  for (const input of [
    { ...router(), scope: '..' }, { ...router(), hidden: true }, { ...router(), extra: 'test-api-token' },
    { provider: 'openrouter', credentials: { key: 'OPENROUTER_KEY', extra: 'OPENROUTER_KEY' } },
    { provider: 'gamma', credentials: { key: 'GAMMA_KEY' }, scope: 'work' },
    { provider: 'vercel', credentials: { team: 'VERCEL_TOKEN' } },
    { provider: 'vercel-ai-gateway', credentials: { gateway: 'VERCEL_TOKEN' } },
    { provider: 'vercel-ai-gateway', credentials: { gateway: 'AI_GATEWAY_KEY', team: 'AI_GATEWAY_KEY' } },
  ]) await assert.rejects(accounts.addProvider(input), /Invalid usage account/);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  const boat = { provider: 'boat', credentials: { key: 'BOAT_KEY' } };
  await accounts.addProvider(boat);
  await assert.rejects(accounts.addProvider({ ...boat, scope: 'personal' }), /Duplicate/);
  const gateway = { provider: 'vercel-ai-gateway', credentials: { gateway: 'AI_GATEWAY_KEY', team: 'VERCEL_TOKEN' } };
  await accounts.addProvider(gateway);
  await assert.rejects(accounts.addProvider({ ...gateway, credentials: { team: 'VERCEL_TOKEN', gateway: 'AI_GATEWAY_KEY' } }), /Duplicate/);
});

test('unknown, malformed and conflicting rows survive other edits and can be hidden and removed', async (t) => {
  const { profilesFile, root, accounts, store, stored } = await fixture(t);
  await writeFile(profilesFile, JSON.stringify([{ id: 'old', codexHome: join(root, 'old') }]));
  const rows = [
    { id: 'later', label: 'Future', provider: 'future', extension: { keep: 1 } },
    { id: 'broken', provider: 'openrouter', credentials: { key: 'GITHUB_TOKEN' } },
    { id: 'old', ...router() }, null, { provider: 'gamma', label: 1 }, { id: 'ok', ...router() },
  ];
  await store(rows);
  await accounts.addProvider(router('WORK_OPENROUTER_KEY'));
  assert.deepEqual((await stored()).slice(0, rows.length), rows);
  const list = await accounts.list();
  assert.equal(new Set(list.map(({ id }) => id)).size, list.length);
  assert.deepEqual(list.map((item) => item.provider), ['codex-chatgpt', ...Array(5).fill('unknown'), 'openrouter', 'openrouter']);
  assert.doesNotMatch(JSON.stringify(list), /extension|GITHUB_TOKEN/);
  const reader = createReader({ env: {} });
  for (const profile of list.slice(1, 6)) {
    const result = await reader.read(profile);
    assert.deepEqual([result.provider, result.state, result.errors[0].kind], ['unknown', 'unsupported', 'newer_version']);
    await accounts.patchProfile(profile.id, { hidden: true });
    const updated = (await accounts.list()).find(({ id }) => id === profile.id);
    assert.deepEqual([updated.provider, updated.hidden], ['unknown', true]);
  }
  const changed = await stored();
  assert.deepEqual(changed[0], { ...rows[0], hidden: true });
  assert.deepEqual(changed[2].original, rows[2]);
  assert.deepEqual(changed[3].original, null);
  for (const { id } of list.slice(1, 6)) await accounts.removeProfile(id);
  assert.deepEqual((await accounts.list()).map(({ provider }) => provider), ['codex-chatgpt', 'openrouter', 'openrouter']);
});

for (const content of ['{"accounts":', '{"schemaVersion":2,"accounts":[]}', '{"schemaVersion":1,"accounts":false}']) {
  test('damaged settings stay in place on reads and are set aside on a write: ' + content, async (t) => {
    const { root, file, accounts, stored } = await fixture(t);
    const old = await accounts.addProvider({ provider: 'claude-code' });
    await writeFile(file, content);
    assert.deepEqual((await accounts.list()).map(({ id }) => id), [old.id]);
    assert.equal(await readFile(file, 'utf8'), content);
    await accounts.addProvider(router());
    const copies = (await readdir(root)).filter((name) => name.startsWith('usage-accounts.json.unreadable-'));
    assert.equal(copies.length, 1);
    assert.equal(await readFile(join(root, copies[0]), 'utf8'), content);
    assert.equal((await stored()).length, 1);
  });
}

test('a possibly temporary read error never replaces the key file', async (t) => {
  const { accounts, root, file } = await fixture(t);
  const old = await accounts.addProvider({ provider: 'claude-code' });
  await symlink(file, file);
  assert.equal((await accounts.list())[0].id, old.id);
  await assert.rejects(accounts.addProvider(router()), { code: 'ELOOP' });
  await assert.rejects(readFile(file), { code: 'ELOOP' });
  assert.deepEqual((await readdir(root)).sort(), ['profiles.json', 'usage-accounts.json']);
});

test('the combined limit protects the fiftieth account, including automatic additions', async (t) => {
  const { accounts, store } = await fixture(t);
  await accounts.addProvider({ provider: 'claude-code' });
  await store(Array.from({ length: 48 }, (_, n) => ({ id: 'router_' + n, ...router('OPENROUTER_KEY_' + n) })));
  await accounts.addProvider(router());
  const message = 'The dashboard already has 50 accounts.';
  for (const input of [router('WORK_OPENROUTER_KEY'), { provider: 'amp' }]) await assert.rejects(accounts.addProvider(input), { message });
  await assert.rejects(accounts.startLogin('extra'), { message });
  await accounts.setUsagePreferences({ localCredentials: true });
  await assert.rejects(accounts.ensureDefaultClaude({ force: true }), { message });
  assert.equal(await accounts.ensureDefaultClaude(), null);
  assert.equal(await accounts.defaultClaudeCandidate(), null);
  assert.equal((await accounts.list()).length, 50);
});

test('live locks time out, two processes recover a dead owner and lose no additions', { timeout: 20_000 }, async (t) => {
  const { profilesFile, root, stored } = await fixture(t);
  await withAccountLock(root, () => assert.rejects(withAccountLock(root, () => assert.fail(), 5), /Another process/));
  const run = (code) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], {
    timeout: 10_000, env: { HOME: root, SUBSET_USAGE_PROFILES_FILE: profilesFile },
  });
  await run(`import { withAccountLock } from '${new URL('../src/key-accounts.mjs', import.meta.url).href}';
    await withAccountLock(process.env.HOME, () => process.exit(0));`);
  const writer = (prefix) => run(`import { createAccounts } from '${new URL('../src/accounts.mjs', import.meta.url).href}';
    const accounts = createAccounts({ profilesFile: process.env.SUBSET_USAGE_PROFILES_FILE });
    for (let i = 0; i < 10; i++) await accounts.addProvider({ provider: 'openrouter', credentials: { key: '${prefix}_OPENROUTER_' + i } });`);
  await Promise.all([writer('FIRST'), writer('SECOND')]);
  const rows = await stored();
  assert.equal(rows.length, 20);
  assert.equal(new Set(rows.map((row) => row.credentials.key)).size, 20);
  assert.deepEqual(await readdir(root), ['usage-accounts.json']);
});

test('a profile deletion rejected by settings validation leaves its collector installed', async (t) => {
  const { accounts, file, profilesFile, root } = await fixture(t);
  const dir = join(root, 'claude');
  await mkdir(dir);
  const settings = join(dir, 'settings.json');
  await writeFile(settings, '{}');
  await writeFile(profilesFile, JSON.stringify([{ id: 'claude', label: '', provider: 'claude-code',
    claudeConfigDir: dir, snapshotFile: join(root, 'snapshot.json') }]));
  const command = 'test-collector';
  await accounts.installCollector('claude', command);
  await symlink(file, file);
  await assert.rejects(accounts.removeProfile('claude'));
  assert.equal(JSON.parse(await readFile(settings, 'utf8')).statusLine.command, command);
});

test('an account lock whose PID was reused can be recovered', async (t) => {
  const { root } = await fixture(t);
  const lock = join(root, 'usage-accounts.lock');
  await mkdir(lock);
  await writeFile(join(lock, process.pid + '-00000000-0000-4000-8000-000000000001.' + (process.platform === 'linux' ? 'linux-0' : Buffer.from('older process').toString('base64url'))), '');
  assert.equal(await withAccountLock(root, async () => 'updated', 1_000), 'updated');
});
