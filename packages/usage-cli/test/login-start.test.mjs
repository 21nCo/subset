import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { createLoginStart, needsInstall, notOurs } from '../src/login-start.mjs';

// Every test has a LaunchAgents folder of its own; the real one is never named.
async function machine(t, options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'usage-login-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cellar = join(root, 'Cellar/node/1.0/bin');
  const lib = join(root, 'lib/node_modules/@subset.dev/usage/dist');
  const bin = join(root, 'bin');
  for (const folder of [cellar, lib, bin]) await mkdir(folder, { recursive: true });
  await writeFile(join(cellar, 'node'), '');
  await writeFile(join(lib, 'cli.mjs'), '');
  await symlink(join(cellar, 'node'), join(bin, 'node'));
  await symlink(join(lib, 'cli.mjs'), join(bin, 'subset-usage'));
  const folder = join(root, 'LaunchAgents');
  const file = join(folder, 'dev.subset.usage.plist');
  const programs = join(root, 'data/bin');
  const starter = join(programs, 'Subset Usage');
  const make = (more = {}) => createLoginStart({ folder, programs, program: join(cellar, 'node'), script: join(lib, 'cli.mjs'), started: join(bin, 'subset-usage'),
    path: [bin, './relative', join(root, 'x/_npx/1/node_modules/.bin')].join(delimiter), platform: 'darwin', temporary: (path) => path.includes('/_npx/'), ...options, ...more });
  return { root, cellar, lib, bin, folder, file, starter, make };
}

test('it is off until it is turned on, and turning it off takes the file away', async (t) => {
  const { folder, file, starter, bin, make } = await machine(t);
  const login = make();
  assert.deepEqual(await login.state(), { supported: true, on: false });
  assert.deepEqual(await login.enable(), { supported: true, on: true });
  assert.deepEqual(await readdir(folder), ['dev.subset.usage.plist']);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(starter)).mode & 0o777, 0o700);
  const text = await readFile(starter, 'utf8');
  assert.ok(text.endsWith(`exec '${bin}/node' '${bin}/subset-usage' serve --no-open\n`));
  assert.doesNotMatch(text, /_npx|relative/);
  const item = await readFile(file, 'utf8');
  assert.match(item, /StandardOutPath<\/key>\s*<string>\/dev\/null/);
  assert.ok(item.includes(`<string>${starter}</string>`));
  assert.deepEqual(await login.disable(), { supported: true, on: false });
  assert.deepEqual(await readdir(folder), []);
  await assert.rejects(stat(starter), { code: 'ENOENT' });
  assert.deepEqual(await login.disable(), { supported: true, on: false });
});

test('turning it off while it is being turned on ends with it off', async (t) => {
  const { folder, starter, make } = await machine(t);
  const login = make();
  let off;
  // Asked right before the first of the two files is written.
  await login.enable(() => { off ??= login.disable(); });
  assert.deepEqual(await off, { supported: true, on: false });
  assert.deepEqual(await login.state(), { supported: true, on: false });
  assert.deepEqual(await readdir(folder), []);
  await assert.rejects(stat(starter), { code: 'ENOENT' });
  // The last one asked for counts, also after one that failed.
  const refused = login.enable(() => { throw new Error('The browser was removed.'); });
  const on = login.enable();
  await assert.rejects(refused, /The browser was removed/);
  assert.deepEqual(await on, { supported: true, on: true });
});

test('macOS can read the file, with signs that XML needs escaped', { skip: process.platform !== 'darwin' }, async (t) => {
  const { root, file, make } = await machine(t);
  const programs = join(root, 'data & <more>');
  await make({ programs }).enable();
  assert.equal(spawnSync('/usr/bin/plutil', ['-lint', file]).status, 0);
  const { stdout } = spawnSync('/usr/bin/plutil', ['-extract', 'ProgramArguments.0', 'raw', file], { encoding: 'utf8' });
  assert.equal(stdout.trim(), join(programs, 'Subset Usage'));
});

test('the program gets only this configuration and a PATH, whatever signs are in them', async (t) => {
  const { root, bin, starter, make } = await machine(t);
  const seen = join(root, 'seen');
  await rm(join(bin, 'node'));
  await rm(join(root, 'Cellar/node/1.0/bin/node'));
  await writeFile(join(root, 'Cellar/node/1.0/bin/node'), `#!/bin/sh\n/usr/bin/env > '${seen}'\necho "$@" >> '${seen}'\n`, { mode: 0o700 });
  await symlink(join(root, 'Cellar/node/1.0/bin/node'), join(bin, 'node'));
  const settings = { SUBSET_USAGE_DATA_DIR: "/it's $HOME `x` & <more>", SUBSET_USAGE_PORT: undefined };
  await make({ settings }).enable();
  assert.equal(spawnSync(starter, { env: {}, encoding: 'utf8' }).status, 0);
  const text = await readFile(seen, 'utf8');
  assert.ok(text.split('\n').includes(`SUBSET_USAGE_DATA_DIR=${settings.SUBSET_USAGE_DATA_DIR}`));
  assert.ok(text.includes(`PATH=${bin}:`));
  assert.ok(text.endsWith(`${bin}/subset-usage serve --no-open\n`));
  assert.doesNotMatch(await readFile(starter, 'utf8'), /HOME=|SUBSET_USAGE_PORT/);
  assert.deepEqual(await make({ settings }).state(), { supported: true, on: true });
  assert.deepEqual(await make({ settings: { SUBSET_USAGE_DATA_DIR: '/other' } }).state(), { supported: true, on: false, reason: 'moved' });
});

test('an update of Node behind its link changes nothing', async (t) => {
  const { root, bin, cellar, make } = await machine(t);
  const login = make();
  await login.enable();
  await rename(cellar, join(root, 'new'));
  await rm(join(bin, 'node'));
  await symlink(join(root, 'new/node'), join(bin, 'node'));
  assert.deepEqual(await login.state(), { supported: true, on: true });
});

test('a program that is gone is said, and the next start of this configuration repairs it', async (t) => {
  const { root, lib, bin, starter, make } = await machine(t);
  await make().enable();
  await rm(join(bin, 'subset-usage'));
  const moved = join(root, 'elsewhere');
  await rename(lib, moved);
  const login = make({ script: join(moved, 'cli.mjs'), started: join(moved, 'cli.mjs') });
  assert.deepEqual(await login.state(), { supported: true, on: false, reason: 'moved' });
  await make({ script: join(moved, 'cli.mjs'), settings: { SUBSET_USAGE_DATA_DIR: '/other' } }).repair();
  assert.ok(!(await readFile(starter, 'utf8')).includes(moved));
  await login.repair();
  assert.deepEqual(await login.state(), { supported: true, on: true });
});

test('a start never turns it on by itself', async (t) => {
  const { folder, make } = await machine(t);
  await make().repair();
  await assert.rejects(readdir(folder), { code: 'ENOENT' });
});

test('from the cache of npx it says what is needed instead', async (t) => {
  const { root, folder, make } = await machine(t);
  const cache = join(root, '_npx/1/node_modules/@subset.dev/usage/dist');
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, 'cli.mjs'), '');
  const login = make({ script: join(cache, 'cli.mjs') });
  assert.deepEqual(await login.state(), { supported: true, on: false, reason: 'npx' });
  await assert.rejects(login.enable(), { message: needsInstall });
  await assert.rejects(readdir(folder), { code: 'ENOENT' });
});

test('a file that is not ours is never changed or removed', async (t) => {
  const { root, folder, file, make } = await machine(t);
  const login = make();
  await mkdir(folder);
  await writeFile(file, '<plist>mine</plist>');
  await assert.rejects(login.enable(), { message: notOurs });
  await assert.rejects(login.disable(), { message: notOurs });
  assert.equal(await readFile(file, 'utf8'), '<plist>mine</plist>');
  await rename(file, join(root, 'other'));
  await symlink(join(root, 'other'), file);
  await assert.rejects(login.enable(), { message: notOurs });
  assert.equal((await login.state()).on, false);
});

test('a folder that others can change is refused', async (t) => {
  const { folder, make } = await machine(t);
  await mkdir(folder);
  await chmod(folder, 0o777);
  await assert.rejects(make().enable(), /Others can change/);
  assert.deepEqual(await readdir(folder), []);
});

test('other systems do not have it', async (t) => {
  const { folder, make } = await machine(t);
  const login = make({ platform: 'linux' });
  assert.deepEqual(await login.state(), { supported: false, on: false, reason: 'platform' });
  await assert.rejects(login.enable());
  await assert.rejects(readdir(folder), { code: 'ENOENT' });
});
