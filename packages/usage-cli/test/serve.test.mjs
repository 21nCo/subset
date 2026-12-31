import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { removeForeignCollectors } from '../src/own-folder.mjs';
import { removeOpeningPages } from '@subset.dev/local-access/opening-page';
import { cookieOf, exchange, hostDirectory, linkIn, noDevFn, startServe } from './serve-fixture.mjs';

/** A data and a config directory, a dashboard page, and no real sign-in of the developer's. */
async function sandbox(t, profiles = []) {
  const root = await mkdtemp(join(tmpdir(), 'su-'));
  const [bin, config, data, web] = ['bin', 'config', 'data', 'web'].map((name) => join(root, name));
  for (const directory of [bin, config, data, web]) await mkdir(directory);
  await writeFile(join(web, 'index.html'), '<!doctype html><title>Usage</title>');
  await writeFile(join(config, 'profiles.json'), JSON.stringify(profiles));
  const env = { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(root, 'no-claude'),
    SUBSET_USAGE_PROFILES_FILE: join(config, 'profiles.json'), SUBSET_USAGE_DATA_DIR: data, SUBSET_USAGE_WEB_DIR: web, NODE_OPTIONS: noDevFn };
  const servers = [];
  t.after(async () => { for (const server of servers) await server.stop('SIGKILL'); await rm(root, { recursive: true, force: true }); });
  const start = async () => { const server = await startServe(env); servers.push(server); return server; };
  return { root, bin, config, data, env, start };
}
const second = (env, args = []) => spawnSync(process.execPath, ['src/server.mjs', 'serve', '--no-open', ...args], { cwd: hostDirectory, env, encoding: 'utf8', timeout: 20_000 });

test('every API route needs the session cookie, which only the one-time link gives', async (t) => {
  const { data, start } = await sandbox(t);
  const server = await start();
  const forged = { 'X-Subset-Request': '1' };
  const routes = [['GET', '/api/status'], ['GET', '/api/profiles'], ['GET', '/api/preferences'], ['GET', '/api/history'], ['GET', '/api/stored-logins'], ['GET', '/api/unknown'],
    ['PUT', '/api/preferences', { localCredentials: true }], ['POST', '/api/profiles', { provider: 'claude-code' }], ['DELETE', '/api/history'], ['GET', '/api/session']];
  for (const [method, path, body] of routes) {
    for (const extra of [forged, { ...forged, Cookie: `subset_usage_${server.port}=forged` }, { ...forged, Cookie: `subset_usage_${server.port}=` }]) {
      assert.equal((await server.request(path, method, body, server.base, extra)).status, 401, `${method} ${path}`);
    }
  }
  assert.deepEqual(JSON.parse(await readFile(join(data, '..', 'config', 'profiles.json'), 'utf8')), []);

  // The exchange keeps the header and origin checks, and refuses anything but the nonce.
  assert.equal((await exchange(server.link, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await exchange(server.link, { Origin: 'http://127.0.0.1:1' })).status, 403);
  assert.equal((await exchange(server.link, { 'X-Subset-Request': '0' })).status, 403);
  assert.equal((await exchange(`${server.link}x`)).status, 401);
  for (const body of [{}, { nonce: '' }, { nonce: 1 }, { nonce: [server.link] }]) assert.equal((await server.request('/api/session', 'POST', body)).status, 401);

  const opened = await exchange(server.link);
  assert.equal(opened.status, 200);
  assert.match(opened.headers.get('set-cookie'), new RegExp(`^subset_usage_${server.port}=[\\w-]{43}; HttpOnly; SameSite=Strict; Path=/$`));
  const cookie = cookieOf(opened);
  const nonce = server.link.split('=')[1];
  assert.equal(cookie.includes(nonce), false);
  assert.equal((await exchange(server.link)).status, 401, 'a link works once');
  const key = (await opened.json()).session;
  assert.match(key, /^[\w-]{43}$/);
  assert.equal(cookie.includes(key), false);
  const signedIn = { ...forged, 'X-Subset-Session': key };
  assert.equal((await server.request('/api/preferences', 'GET', undefined, server.base, { ...signedIn, Cookie: `other=1; ${cookie}` })).status, 200);
  // A browser also sends the cookie to other servers on this computer, so neither half is enough alone.
  for (const extra of [{ ...forged, Cookie: cookie }, { ...forged, Cookie: cookie, 'X-Subset-Session': '' }, { ...forged, Cookie: cookie, 'X-Subset-Session': cookie.split('=')[1] }, signedIn]) {
    assert.equal((await server.request('/api/preferences', 'GET', undefined, server.base, extra)).status, 401);
    assert.equal((await server.request('/api/preferences', 'PUT', { localCredentials: true }, server.base, extra)).status, 401);
  }
  // The session does not replace the other checks.
  assert.equal((await server.request('/api/preferences', 'GET', undefined, server.base, { 'X-Subset-Session': key, Cookie: cookie })).status, 403);
  assert.equal((await server.request('/api/preferences', 'PUT', { localCredentials: false }, '', { ...signedIn, Cookie: cookie })).status, 403);

  // Neither secret is logged or written to disk.
  assert.doesNotMatch(server.stderr(), new RegExp(nonce));
  for (const name of await readdir(data, { recursive: true })) {
    if (!(await stat(join(data, name))).isFile()) continue;
    const text = await readFile(join(data, name), 'utf8');
    assert.equal(text.includes(nonce) || text.includes(cookie.split('=')[1]) || text.includes(key), false, name);
  }
});

test('every request of the dashboard page sends its session key', async () => {
  const read = (path) => readFile(join(hostDirectory, '../..', path), 'utf8');
  const source = await read('packages/usage/src/dashboard/client.ts');
  // One function sends every request, and nothing else on the page sends any.
  assert.equal([...source.matchAll(/\bsend\(/g)].length, 1);
  assert.match(source, /await send\('\/api\/' \+ path, \{[^;]*'X-Subset-Request': '1', 'X-Subset-Session': key\(\)/);
  const pages = await Promise.all((await readdir(join(hostDirectory, '../../packages/usage/src/dashboard')))
    .filter((name) => name !== 'client.ts').map((name) => read('packages/usage/src/dashboard/' + name)));
  for (const page of [...pages, await read('apps/usage/src/App.svelte')]) assert.doesNotMatch(page, /\bfetch\(|XMLHttpRequest|sendBeacon/);
});

test('only the embedded page may be framed by another local page', async (t) => {
  const server = await (await sandbox(t)).start();
  const ancestors = async (path) => /frame-ancestors ([^;]*)/.exec((await server.request(path)).headers.get('content-security-policy'))[1];
  for (const path of ['/', '/index.html', '/?embedded=0', '/other?embedded=1', '/api/status?embedded=1']) assert.equal(await ancestors(path), "'self'", path);
  assert.equal(await ancestors('/?embedded=1'), "'self' http://127.0.0.1:* http://localhost:*");
});

test('a page without a session names the command it was started with, which gives a new session', async (t) => {
  for (const [started, name] of [[undefined, 'subset-usage'], ['subset usage', 'subset usage'], ['subset usage; ls', 'subset-usage']]) {
    const { env, start } = await sandbox(t);
    delete env.SUBSET_COMMAND;
    if (started) env.SUBSET_COMMAND = started;
    const server = await start();
    const refused = await server.request('/api/status', 'GET', undefined, server.base, { 'X-Subset-Request': '1' });
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { error: 'The dashboard has no session.', command: name });
    const again = second(env);
    assert.equal(again.status, 0, again.stderr);
    assert.equal((await exchange(linkIn(again.stdout))).status, 200);
  }
});

test('a second serve opens the running dashboard, or names it, and never starts beside it', async (t) => {
  const { data, config, root, env, start } = await sandbox(t);
  const server = await start();
  const locks = [join(data, 'usage-serve.lock'), join(config, 'usage-serve.lock')];
  const before = await Promise.all(locks.map((path) => readFile(path, 'utf8')));
  for (const path of locks) assert.equal((await stat(path)).mode & 0o077, 0);
  const { socket } = JSON.parse(before[0]);
  if (socket) assert.equal((await stat(socket)).mode & 0o077, 0);

  const again = second(env);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, new RegExp(`^Subset usage is already running at ${server.base} \\(PID ${server.child.pid}\\)\\.$`, 'm'));
  assert.equal((await exchange(linkIn(again.stdout))).status, 200);
  assert.notEqual(linkIn(again.stdout), server.link);

  // Another port, or only one of the two directories in common, names the running one.
  const others = [second(env, ['--port', String(server.port === 65535 ? 65534 : server.port + 1)]),
    second({ ...env, SUBSET_USAGE_DATA_DIR: join(root, 'data-2') }),
    second({ ...env, SUBSET_USAGE_PROFILES_FILE: join(root, 'config-2', 'profiles.json') })];
  for (const other of others) {
    assert.equal(other.status, 1);
    assert.equal(other.stdout, '');
    assert.ok(other.stderr.includes(`already running at ${server.base} (PID ${server.child.pid})`), other.stderr);
    assert.doesNotMatch(other.stderr, /session=/);
  }
  assert.deepEqual(await Promise.all(locks.map((path) => readFile(path, 'utf8'))), before);

  await server.stop();
  for (const path of [...locks, ...(socket ? [socket] : [])]) await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('while another version still runs, the command says so in one sentence and starts nothing', async (t) => {
  const { data, config, env, start } = await sandbox(t);
  const server = await start();
  const { version } = JSON.parse(await readFile(join(hostDirectory, 'package.json'), 'utf8'));
  assert.equal((await (await server.request('/api/access')).json()).version, version);
  const locks = [join(data, 'usage-serve.lock'), join(config, 'usage-serve.lock')];
  const { version: own, ...before } = JSON.parse(await readFile(locks[0], 'utf8'));
  assert.equal(own, version);
  // 0.4.0 wrote no version. The options do not matter here, and a version that is none is not repeated.
  for (const [lock, name] of [[before, 'An older version of Subset Usage'], [{ ...before, version: '0.4.9' }, 'Subset Usage 0.4.9'], [{ ...before, version: '\u001b[2J' }, 'An older version of Subset Usage']]) {
    for (const path of locks) await writeFile(path, JSON.stringify(lock));
    for (const args of [[], ['--port', '1']]) {
      const again = second(env, args);
      assert.equal(again.status, 1);
      assert.equal(again.stdout, '');
      assert.equal(again.stderr, `${name} is still running at ${server.base} (PID ${server.child.pid}): stop it with Ctrl-C in its window, then run subset-usage again to start ${version}.\n`);
    }
  }
  assert.equal(server.child.exitCode, null, 'the other program is not stopped');
});

for (const platform of ['darwin', 'linux']) test(`the program that opens the browser on ${platform} gets a private page, never the link or its code`, async (t) => {
  const { root, bin, data, env } = await sandbox(t);
  // Stand-ins for the system's openers write down what they were given.
  const calls = join(root, 'calls');
  for (const name of ['open', 'xdg-open']) await writeFile(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name}" "$@" >> '${calls}.part' && mv '${calls}.part' '${calls}'\n`, { mode: 0o700 });
  const platformFile = join(root, 'platform.mjs');
  await writeFile(platformFile, `Object.defineProperty(process, 'platform', { value: '${platform}' });`);
  const run = () => {
    const child = spawn(process.execPath, ['--import', platformFile, 'src/server.mjs', 'serve'], { cwd: hostDirectory, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = once(child, 'exit');
    const output = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name].on('data', (chunk) => { output[name] += chunk; });
    t.after(async () => { child.kill('SIGKILL'); await exited; });
    return { child, exited, output };
  };
  const until = async (check) => {
    for (let tries = 0; tries < 500; tries += 1) { const value = await check().catch(() => null); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 20)); }
    return assert.fail('timed out');
  };
  const pages = async () => (await readdir(data)).filter((name) => name.startsWith('usage-open-'));
  const opened = async () => {
    const [name, page, ...rest] = (await until(() => readFile(calls, 'utf8'))).trimEnd().split('\n');
    await rm(calls);
    assert.deepEqual([name, rest], [platform === 'darwin' ? 'open' : 'xdg-open', []]);
    const link = /url=(http:\/\/127\.0\.0\.1:\d+\/#session=([\w-]{43}))">/.exec(await readFile(page, 'utf8'));
    assert.ok(page.startsWith(join(data, 'usage-open-')) && !page.includes('session') && !page.includes(link[2]), page);
    assert.equal((await stat(page)).mode & 0o777, 0o600);
    assert.equal((await stat(join(page, '..'))).mode & 0o777, 0o700);
    return { page, link: link[1] };
  };

  // A page left by a server that was killed goes at the next start; other files stay.
  await mkdir(join(data, `usage-open-${'0'.repeat(32)}`));
  await writeFile(join(data, 'usage-open-notes'), 'mine');
  const first = run();
  const one = await opened();
  assert.equal((await pages()).length, 2);
  assert.equal(linkIn(first.output.stdout), platform === 'linux' ? one.link : undefined);

  // A second start writes its own page, and each goes when its own code is exchanged.
  const again = run();
  const two = await opened();
  await again.exited;
  assert.notEqual(two.link, one.link);
  assert.equal((await exchange(`${two.link}x`)).status, 401);
  assert.equal((await stat(two.page)).isFile(), true);
  assert.equal((await exchange(two.link)).status, 200);
  await assert.rejects(stat(two.page), { code: 'ENOENT' });
  assert.equal((await stat(one.page)).isFile(), true);

  // Without an exchange the page goes when the server stops.
  first.child.kill('SIGTERM');
  await first.exited;
  assert.deepEqual(await pages(), ['usage-open-notes']);
  assert.equal(first.output.stderr, '');

  // When the browser cannot be started, the link is printed and no page stays.
  for (const name of ['open', 'xdg-open']) await rm(join(bin, name));
  env.PATH = bin;
  const without = run();
  const link = await until(async () => /Could not open/.test(without.output.stderr) && linkIn(without.output.stdout));
  assert.deepEqual(await pages(), ['usage-open-notes']);
  assert.equal((await exchange(link)).status, 200);
});

test('the README describes printed links and Windows session recovery', async () => {
  const docs = await readFile(join(hostDirectory, 'README.md'), 'utf8');
  const browsers = docs.split('## Browsers\n')[1].split('## ')[0];
  assert.match(browsers, /On Linux, Usage tries to open the browser and also prints a one-time link/);
  assert.match(browsers, /On Windows, open the printed link/);
  assert.match(browsers, /Over SSH or on Linux[^.]+open the link it prints in that browser\. This also works while Usage is running\./);
  assert.match(browsers, /On Windows, stop Usage if it is running, then start it again .*open the new one-time link\./);
  const local = docs.split('## Local files and permissions\n')[1].split('## ')[0];
  assert.match(local, /lost its session on Windows, stop Usage and start it again, then open the new one-time link/);
});

test('no page is written where the server gives files out, nor on Windows, and the link is printed', async (t) => {
  const { root, bin, data, env } = await sandbox(t);
  const calls = join(root, 'calls');
  for (const name of ['open', 'xdg-open', 'cmd']) await writeFile(join(bin, name), `#!/bin/sh\necho "${name}" "$@" >> '${calls}'\n`, { mode: 0o700 });
  const inside = join(data, 'inside');
  const linked = join(root, 'linked');
  await mkdir(inside);
  await symlink(data, linked);
  for (const directory of [data, inside]) await writeFile(join(directory, 'index.html'), '<!doctype html><title>Usage</title>');
  const cases = [['darwin', data, data], ['linux', data, inside], ['darwin', linked, inside], ['win32', env.SUBSET_USAGE_WEB_DIR, data]];
  for (const [platform, web, folder] of cases) {
    const platformFile = join(root, `${platform}.mjs`);
    await writeFile(platformFile, `Object.defineProperty(process, 'platform', { value: '${platform}' });`);
    const child = spawn(process.execPath, ['--import', platformFile, 'src/server.mjs', 'serve'], { cwd: hostDirectory, env: { ...env, SUBSET_USAGE_WEB_DIR: web, SUBSET_USAGE_DATA_DIR: folder }, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = once(child, 'exit');
    t.after(async () => { child.kill('SIGKILL'); await exited; });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
    for (let tries = 0; tries < 250 && !(linkIn(output) && /Could not open/.test(output)); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(output, /Could not open a browser/, `${platform} ${web}`);
    assert.deepEqual((await readdir(folder)).filter((name) => name.startsWith('usage-open-')), []);
    assert.equal((await exchange(linkIn(output))).status, 200);
    child.kill('SIGTERM');
    await exited;
  }
  await assert.rejects(stat(calls), { code: 'ENOENT' }, 'no program is started');
});

test('the data folder and its bin are writable for their owner only, and another user\'s are refused', async (t) => {
  const { root, data, config, env, start } = await sandbox(t);
  const mode = async (path) => (await stat(path)).mode & 0o777;
  await mkdir(join(data, 'bin'));
  for (const folder of [data, join(data, 'bin'), config]) await chmod(folder, 0o777);
  const server = await start();
  assert.deepEqual(await Promise.all([data, join(data, 'bin'), config].map(mode)), [0o755, 0o755, 0o777]);
  await server.stop();

  // A link of the user's own to a folder elsewhere goes on working, and the folder it leads to is the one that counts.
  const elsewhere = join(root, 'elsewhere');
  await mkdir(elsewhere);
  await chmod(elsewhere, 0o775);
  await symlink(elsewhere, join(root, 'link'));
  const linked = await startServe({ ...env, SUBSET_USAGE_DATA_DIR: join(root, 'link') });
  t.after(() => linked.stop('SIGKILL'));
  assert.equal(await mode(elsewhere), 0o755);
  await linked.stop();

  const other = join(root, 'other.mjs');
  await writeFile(other, 'const own = process.getuid(); process.getuid = () => own + 1;');
  const refused = second({ ...env, NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${pathToFileURL(other).href}` });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^Could not start the dashboard: its data folder /);
  assert.deepEqual((await readdir(data)).filter((name) => name === 'usage-serve.lock'), []);
});

test('a data folder inside a folder everybody can write to is refused unchanged, a shared temp folder or a group\'s is not', async (t) => {
  const { root, env } = await sandbox(t);
  const above = join(root, 'above');
  const there = join(above, 'data');
  await mkdir(there, { recursive: true });
  await chmod(there, 0o777);
  await chmod(above, 0o777);
  for (const folder of [there, join(above, 'new')]) {
    const { status, stderr } = second({ ...env, SUBSET_USAGE_DATA_DIR: folder });
    assert.equal(status, 1);
    assert.match(stderr, /^Could not start the dashboard: its data folder .* \(EACCES\)\.\n$/);
  }
  assert.deepEqual(await readdir(above), ['data'], 'no folder is made');
  assert.deepEqual(await readdir(there), []);
  assert.equal((await stat(there)).mode & 0o777, 0o777);
  for (const mode of [0o1777, 0o775]) {
    await chmod(above, mode);
    assert.equal((await stat(above)).mode & 0o7777, mode);
    const server = await startServe({ ...env, SUBSET_USAGE_DATA_DIR: there });
    t.after(() => server.stop('SIGKILL'));
    await server.stop();
  }
});

test('an access list of a Mac lets nobody else write to the data folder, its bin or the sign-ins, and what it denies stays denied', { skip: process.platform !== 'darwin' }, async (t) => {
  const { data, start } = await sandbox(t);
  const folders = [data, join(data, 'bin'), join(data, 'codex-accounts')];
  for (const folder of folders) {
    await mkdir(folder, { recursive: true });
    for (const entry of ['everyone allow add_file,delete_child', '_www deny list,search', '_www allow add_file']) assert.equal(spawnSync('/bin/chmod', ['+a', entry, folder]).status, 0);
  }
  const lists = () => folders.map((folder) => {
    const { status, stdout } = spawnSync('/bin/ls', ['-lde', folder], { encoding: 'utf8' });
    assert.equal(status, 0);
    return stdout.match(/ (allow|deny) /g).map((word) => word.trim()).sort();
  });
  assert.deepEqual(lists(), folders.map(() => ['allow', 'allow', 'deny']));
  await (await start()).stop();
  assert.deepEqual(lists(), folders.map(() => ['deny']));
});

test('a Mac\'s access list: only what allows is removed, and a foreign folder, a failure or an entry that stays is refused', async (t) => {
  const { root, data } = await sandbox(t);
  // Pretends to be a Mac, on every system: its `ls` prints this list, its `chmod` removes the entry of that number.
  const mac = join(root, 'mac.mjs');
  await writeFile(mac, `import child from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
let { entries, fails, stays, taken, foreign } = JSON.parse(process.argv[1]);
os.type = () => 'Darwin';
child.spawnSync = (command, args) => {
  if (command === fails) return { status: 1, stdout: '' };
  if (command === '/bin/chmod' && taken) foreign = true;
  if (command === '/bin/chmod' && !stays) entries.splice(Number(args[1]), 1);
  return { status: 0, stdout: ['drwx------+ 2 me  staff  64 .', ...entries.map((entry, index) => ' ' + index + ': ' + entry), ''].join('\\n') };
};
const { lstat } = fs;
fs.lstat = async (path) => { const found = await lstat(path); if (foreign) found.uid += 1; return found; };
syncBuiltinESMExports();
const { ownFolder } = await import(${JSON.stringify(new URL('../src/own-folder.mjs', import.meta.url).href)});
const result = await ownFolder(${JSON.stringify(data)}).then(() => 'own', (error) => error.code);
console.log(JSON.stringify([result, entries]));
`);
  const own = (entries, how = {}) => {
    const { stdout } = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(mac).href)})`, JSON.stringify({ entries, ...how })], { encoding: 'utf8', timeout: 10_000 });
    assert.notEqual(stdout, '', 'it came to an end');
    return JSON.parse(stdout);
  };
  const allow = 'group:everyone allow add_file';
  const denies = ['group:Ops allow Guests deny add_file', 'user:_www inherited deny list,search'];
  assert.deepEqual(own([denies[0], allow, 'user:_www inherited allow add_file,file_inherit', denies[1], 'user:_www allow ']), ['own', denies]);
  assert.deepEqual(own(Array(128).fill(allow)), ['own', []], 'the most entries a list can hold');
  assert.deepEqual(own(Array(129).fill(allow)), ['EACCES', [allow]]);
  assert.deepEqual(own([allow], { stays: true }), ['EACCES', [allow]]);
  assert.deepEqual(own([allow], { fails: '/bin/ls' }), ['EACCES', [allow]]);
  assert.deepEqual(own([allow], { fails: '/bin/chmod' }), ['EACCES', [allow]]);
  assert.deepEqual(own([allow], { foreign: true }), ['EACCES', [allow]], 'the folder a foreign link leads to keeps its list');
  assert.deepEqual(own([allow], { taken: true }), ['EACCES', []], 'a folder another user takes meanwhile');
});

test('sign-in folders another user put into the data folder are refused and stay, and codex-accounts is writable for its owner only', async (t) => {
  const { root, data, env, start } = await sandbox(t);
  const accounts = join(data, 'codex-accounts');
  await (await start()).stop();
  await assert.rejects(stat(accounts), { code: 'ENOENT' }, 'the check makes no folder');
  await mkdir(join(accounts, 'work'), { recursive: true });
  await writeFile(join(accounts, 'work', 'auth.json'), 'mine');
  await writeFile(join(accounts, '.DS_Store'), 'x');
  await chmod(accounts, 0o777);
  await (await start()).stop();
  assert.equal((await stat(accounts)).mode & 0o777, 0o755);

  // No test can give a file to another user, so these paths only look like it. A link has an owner of its own.
  const other = join(root, 'other.mjs');
  await writeFile(other, `import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
for (const name of process.env.TEST_LINK ? ['lstat'] : ['lstat', 'stat']) {
  const read = fs[name];
  fs[name] = async (path, ...rest) => { if (path === process.env.TEST_UNREADABLE) throw Object.assign(new Error('no'), { code: 'EACCES' }); if (path === process.env.TEST_GONE) await fs.rm(path, { recursive: true, force: true }); const found = await read(path, ...rest); if (path === process.env.TEST_FOREIGN) found.uid += 1; return found; };
}
syncBuiltinESMExports();
`);
  const changed = { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${pathToFileURL(other).href}` };
  const startWith = (path, link = '') => second({ ...changed, TEST_FOREIGN: path, TEST_LINK: link });
  const refused = (path, link) => {
    const { status, stderr } = startWith(path, link);
    assert.equal(status, 1, path);
    assert.match(stderr, /^Could not start the dashboard: its data folder .* \(EACCES\)\.\n$/);
  };
  refused(accounts);
  refused(join(accounts, 'work'));
  refused(join(data, 'bin'), 'link');
  assert.equal(await readFile(join(accounts, 'work', 'auth.json'), 'utf8'), 'mine');
  for (const path of [accounts, join(accounts, 'work')]) assert.equal(second({ ...changed, TEST_UNREADABLE: path }).status, 1, 'what cannot be looked at is refused');
  // A running server may remove an abandoned sign-in while this one looks.
  await mkdir(join(accounts, 'abandoned'));
  const looking = await startServe({ ...changed, TEST_GONE: join(accounts, 'abandoned') });
  t.after(() => looking.stop('SIGKILL'));
  await looking.stop();
  // A link could lead to a folder of the other user later.
  await rm(accounts, { recursive: true });
  await mkdir(join(root, 'now'));
  await symlink(join(root, 'now'), accounts);
  await (await start()).stop();
  refused(accounts, 'link');
  await rm(join(root, 'now'), { recursive: true });
  assert.equal(startWith(accounts, 'link').status, 1);
});

test('a collector another user put into bin is removed, the user\'s own files stay', async (t) => {
  const { data } = await sandbox(t);
  for (const name of ['subset-usage-collect', 'subset-usage-collect-0123456789', 'Subset-usage-collect-0123ABCDEF', 'subset-usage-collector-notes']) await writeFile(join(data, name), 'x');
  await removeForeignCollectors(data);
  assert.equal((await readdir(data)).length, 4);
  // A Mac's disk opens these for the plain name too: a long s, a ligature of two f, and a character that is not seen.
  for (const name of ['\u017fubset-usage-collect-0000000000', 'subset-usage-collect-01234567\ufb00', 'subset\u200d-usage-collect-0123456780']) await writeFile(join(data, name), 'x');
  await removeForeignCollectors(data, process.getuid() + 1);
  assert.deepEqual(await readdir(data), ['subset-usage-collector-notes']);
});

test('no file of the data folder is given out, however the folder is reached from the web folder', async (t) => {
  const { root, data, env } = await sandbox(t);
  const web = env.SUBSET_USAGE_WEB_DIR;
  const inside = join(web, 'state');
  await mkdir(inside);
  await symlink(data, join(web, 'linked'));
  await writeFile(join(web, 'asset.js'), 'asset');
  for (const [folder, path] of [[data, '/linked/notes'], [join(web, 'linked'), '/linked/notes'], [inside, '/state/notes'], [inside, '/STATE/Notes']]) {
    await writeFile(join(folder, 'notes'), 'mine');
    const server = await startServe({ ...env, SUBSET_USAGE_DATA_DIR: folder });
    t.after(() => server.stop('SIGKILL'));
    for (const [name, code] of [['/', 200], ['/asset.js', 200], [path, 404]]) assert.equal((await fetch(`${server.base}${name}`)).status, code, `${folder} ${name}`);
    await server.stop();
  }
  // A web folder inside the data folder is served; the rest of the data folder is not.
  const server = await startServe({ ...env, SUBSET_USAGE_DATA_DIR: root });
  t.after(() => server.stop('SIGKILL'));
  assert.equal((await fetch(`${server.base}/asset.js`)).status, 200);
  assert.equal((await fetch(`${server.base}/linked/notes`)).status, 404);
});

test('the clean-up of opening pages removes only their own file, and a folder only when it is empty', async (t) => {
  const { root, data } = await sandbox(t);
  const folder = (digit) => join(data, `usage-open-${digit.repeat(32)}`);
  const outside = join(root, 'outside');
  for (const directory of [folder('0'), folder('1'), outside]) await mkdir(directory);
  for (const file of [join(folder('0'), 'open.html'), join(folder('0'), 'notes'), join(folder('1'), 'open.html'), join(outside, 'open.html')]) await writeFile(file, 'x');
  await symlink(outside, folder('2'));
  removeOpeningPages(data, 'usage-open-');
  // The page of one code, whose folder was replaced by a link.
  const replaced = join(data, `usage-open-${createHash('sha256').update('code').digest('hex').slice(0, 32)}`);
  await symlink(outside, replaced);
  removeOpeningPages(data, 'usage-open-', 'code');
  for (const link of [folder('2'), replaced]) assert.equal((await lstat(link)).isSymbolicLink(), true);
  assert.deepEqual(await readdir(folder('0')), ['notes']);
  await assert.rejects(stat(folder('1')), { code: 'ENOENT' });
  assert.deepEqual(await readdir(outside), ['open.html']);
});

test('a lock left by a killed server is replaced; one that cannot be read is not', async (t) => {
  const { data, env, start } = await sandbox(t);
  const killed = await start();
  await killed.stop('SIGKILL');
  const left = await readFile(join(data, 'usage-serve.lock'), 'utf8');
  const next = await start();
  assert.notEqual(await readFile(join(data, 'usage-serve.lock'), 'utf8'), left);
  await next.stop();
  assert.deepEqual((await readdir(data)).filter((name) => /^usage-/.test(name)), []);

  await writeFile(join(data, 'usage-serve.lock'), '{');
  const refused = second(env);
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.includes(`delete ${join(data, 'usage-serve.lock')}`), refused.stderr);
  assert.equal(await readFile(join(data, 'usage-serve.lock'), 'utf8'), '{');
});

test('parallel status calls start one codex app-server per profile', async (t) => {
  const { root, bin, config, start } = await sandbox(t);
  const starts = join(root, 'starts');
  await writeFile(join(bin, 'codex'), `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';
appendFileSync(${JSON.stringify(starts)}, process.env.CODEX_HOME + '\\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (!message.id) continue;
  let result = {};
  if (message.method === 'account/read') result = { account: { type: 'chatgpt', planType: 'plus' } };
  if (message.method === 'account/rateLimits/read') result = { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1900000000 } } };
  process.stdout.write(JSON.stringify({ id: message.id, result }) + '\\n');
}
`, { mode: 0o700 });
  const homes = ['one', 'two'].map((name) => join(root, name));
  for (const home of homes) await mkdir(home);
  await writeFile(join(config, 'profiles.json'), JSON.stringify(homes.map((codexHome, index) => ({ id: `codex_${index}`, label: `Codex ${index}`, codexHome }))));
  await writeFile(join(config, 'usage-preferences.json'), JSON.stringify({ localCredentials: true }));
  const server = await start();
  await server.signIn();
  const read = async () => (await (await server.request('/api/status')).json()).accounts.map((account) => [account.label, account.state, account.windows[0]?.usedPercent]);
  const expected = [['Codex 0', 'ok', 10], ['Codex 1', 'ok', 10]];
  for (const accounts of await Promise.all(Array.from({ length: 6 }, read))) assert.deepEqual(accounts, expected);
  assert.deepEqual(await read(), expected);
  assert.deepEqual((await readFile(starts, 'utf8')).trim().split('\n').sort(), [...homes].sort());
  // A reused result shows the account's new name.
  assert.equal((await server.request('/api/profiles/codex_0', 'PATCH', { label: 'Renamed' })).status, 200);
  assert.equal((await read())[0][0], 'Renamed');
});

test('unreadable state files are kept aside, and an unreadable sign-in record hides earlier snapshots', async (t) => {
  const { root, bin, config, data, env, start } = await sandbox(t);
  await writeFile(join(bin, 'claude'), `#!/bin/sh
printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"new@example.com"}'
`, { mode: 0o700 });
  const claudeConfigDir = join(root, 'claude');
  await mkdir(claudeConfigDir);
  await writeFile(join(config, 'profiles.json'), JSON.stringify([{ id: 'claude_work', label: 'Work', provider: 'claude-code', snapshotFile: join(data, 'snapshot.json'), claudeConfigDir }]));
  await writeFile(join(config, 'usage-preferences.json'), JSON.stringify({ localCredentials: true }));
  const collected = spawnSync(process.execPath, ['src/server.mjs', 'collect', '--account', 'claude_work'], { cwd: hostDirectory, env: { ...env, CLAUDE_CONFIG_DIR: claudeConfigDir }, encoding: 'utf8', timeout: 10_000,
    input: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 10, resets_at: 1900000000 } } }) });
  assert.equal(collected.status, 0, collected.stderr);
  const files = { 'usage-history.json': '{"schemaVersion":1,"series":', 'claude-identities.json': '[1' };
  for (const [name, text] of Object.entries(files)) await writeFile(join(data, name), text);
  const aside = async (directory, name) => (await readdir(directory)).filter((entry) => entry.startsWith(`${name}.unreadable-`));

  // A command that only reads hides the snapshot too, and leaves the files alone.
  const status = spawnSync(process.execPath, ['src/server.mjs', 'status'], { cwd: hostDirectory, env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(JSON.parse(status.stdout).accounts[0].errors[0].code, 'claude_identity_changed');
  for (const [name, text] of Object.entries(files)) assert.equal(await readFile(join(data, name), 'utf8'), text);

  const server = await start();
  await server.signIn();
  assert.equal((await server.request('/api/history')).status, 200);
  for (let read = 0; read < 2; read++) {
    const [account] = (await (await server.request('/api/status')).json()).accounts;
    assert.deepEqual([account.email, account.windows, account.errors[0].code], ['new@example.com', [], 'claude_identity_changed']);
  }
  for (const [name, text] of Object.entries(files)) {
    const kept = await aside(data, name);
    assert.equal(kept.length, 1, name);
    assert.equal(await readFile(join(data, kept[0]), 'utf8'), text);
    JSON.parse(await readFile(join(data, name), 'utf8'));
  }
  // Clearing the history clears its unreadable copy as well, and nothing else.
  assert.equal((await server.request('/api/history', 'DELETE')).status, 200);
  assert.deepEqual(await aside(data, 'usage-history.json'), []);
  assert.equal((await aside(data, 'claude-identities.json')).length, 1);
});

test('a failure of the server is a 500 with its code in the log; a refused request is a 400', async (t) => {
  const { config, start } = await sandbox(t);
  const server = await start();
  await server.signIn();
  assert.equal((await server.request('/api/profiles', 'POST', { provider: 'cursor', cursorUserId: 'user_test', credentialEnv: 'GITHUB_TOKEN' })).status, 400);
  assert.equal(server.stderr(), '');
  await rm(join(config, 'profiles.json'));
  await mkdir(join(config, 'profiles.json'));
  const failed = await server.request('/api/profiles');
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: 'Could not read usage profiles configuration.' });
  // The log line can arrive after the response.
  for (let tries = 0; !server.stderr() && tries < 100; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(server.stderr(), /^subset-usage: GET \/api\/profiles failed \(EISDIR\)$/m);
});

test('setup needs a session, lists only matching variable names and checks without saving', async (t) => {
  const { root, config, env, data, start } = await sandbox(t);
  const mock = join(root, 'setup.mjs');
  const calls = join(root, 'calls');
  const clock = join(root, 'clock');
  const now = Date.now();
  await writeFile(clock, String(now));
  await writeFile(mock, `import { appendFile } from 'node:fs/promises';
    import { readFileSync } from 'node:fs';
    import { registry } from '${import.meta.resolve('@subset.dev/usage-core/providers/registry')}';
    Date.now = () => Number(readFileSync(process.env.TEST_CLOCK, 'utf8'));
    registry.openrouter.read = async (profile, ctx) => {
      const answer = await ctx.request('credits');
      return { parts: [{ callId: 'credits', measures: answer.ok
        ? [{ id: 'credit', label: 'Balance', type: 'credit', unit: 'USD', amount: 23, basis: 'provider-reported', expiresAt: null }]
        : [], ...(answer.ok ? {} : { error: { kind: answer.kind, message: 'Read failed.', retryAfterMs: null } }) }] };
    };
    globalThis.fetch = async (url, options) => {
      await appendFile(process.env.TEST_CALLS, 'read\\n');
      if (options.headers.Authorization === 'Bearer ' + process.env.DEVIN_KEY) return Response.json({
        email: process.env.DEVIN_KEY + '@example.com', planStatus: { dailyQuotaRemainingPercent: 2, planInfo: { planName: process.env.DEVIN_KEY } },
      });
      if (options.method === 'POST') return Response.json({ totalPages: 1, teamMemberSpend: [{ userId: 'user_test', spendCents: 15 }] });
      if (options.headers.Authorization === 'Bearer ' + process.env.OPENROUTER_REFUSED) throw new Error(process.env.OPENROUTER_REFUSED);
      return Response.json({});
    };`);
  for (const name of Object.keys(env)) if (!['HOME', 'PATH', 'CLAUDE_CONFIG_DIR', 'SUBSET_USAGE_PROFILES_FILE',
    'SUBSET_USAGE_DATA_DIR', 'SUBSET_USAGE_WEB_DIR'].includes(name)) delete env[name];
  Object.assign(env, {
    NODE_OPTIONS: noDevFn + ' --import=' + pathToFileURL(mock).href, TEST_CALLS: calls, TEST_CLOCK: clock,
    AI_GATEWAY_API_KEY: 'test-api-token', VERCEL_TOKEN: 'test-api-token', GITHUB_TOKEN: 'test-api-token',
    OPENROUTER_KEY: 'test-api-token', OPENROUTER_REFUSED: 'test-api-token-bad', CURSOR_KEY: 'test-api-token',
    UNUSED_OPENROUTER: '', NOTOPENROUTER_KEY: 'test-api-token', DEVIN_KEY: 'test-api-token-devin',
  });
  for (let index = 0; index < 24; index++) env['GAMMA_' + index] = 'test-api-token';
  const server = await start();
  const { request } = server;
  const check = '/api/profiles/check';
  const body = { provider: 'openrouter', credentials: { key: 'OPENROUTER_KEY' } };
  for (const path of ['/api/variables', '/api/measure-history', check]) {
    const response = await (path === check ? request(path, 'POST', body) : request(path));
    assert.equal(response.status, 401);
    assert.doesNotMatch(await response.text(), /test-api-token/);
  }
  await server.signIn();
  assert.equal((await request(check, 'POST', body, '')).status, 403);
  const api = async (path, method, input, expected = 200) => {
    const response = await request(path, method, input);
    const raw = await response.text();
    assert.doesNotMatch(raw, /test-api-token/);
    assert.equal(response.status, expected, raw);
    return JSON.parse(raw);
  };
  const variables = await api('/api/variables');
  assert.deepEqual(variables['vercel-ai-gateway'], { gateway: ['AI_GATEWAY_API_KEY'], team: ['VERCEL_TOKEN'] });
  assert.deepEqual(variables.openrouter.key, ['OPENROUTER_KEY', 'OPENROUTER_REFUSED']);
  assert.deepEqual(variables.cursor.key, ['CURSOR_KEY']);
  assert.equal(variables.gamma.key.length, 20);
  assert.doesNotMatch(JSON.stringify(variables), /GITHUB_TOKEN/);
  const probe = (input) => api(check, 'POST', input);
  const ok = { state: 'ok', errors: [], gives: ['credit'] };
  assert.deepEqual(await Promise.all([probe(body), probe({ ...body, label: 'Other' })]), [ok, ok]);
  assert.deepEqual(await probe(body), ok);
  assert.equal(await readFile(calls, 'utf8'), 'read\n');
  assert.deepEqual(await probe({ ...body, scope: 'work' }), ok);
  const refused = await probe({ ...body, credentials: { key: 'OPENROUTER_REFUSED' } });
  assert.equal(refused.errors[0].kind, 'provider_down');
  assert.deepEqual(refused.gives, []);
  const cursor = { provider: 'cursor', credentials: { key: 'CURSOR_KEY' }, scope: 'user_test' };
  assert.deepEqual(await probe(cursor), { state: 'ok', errors: [], gives: ['spend'] });
  assert.deepEqual(await probe({ provider: 'cursor', credentialEnv: 'CURSOR_KEY', cursorUserId: 'user_test' }),
    { state: 'ok', errors: [], gives: ['spend'] });
  await api(check, 'POST', { provider: 'amp' }, 400);
  await api(check, 'POST', { ...body, credentials: { key: 'GITHUB_TOKEN' } }, 400);
  await api(check, 'POST', { ...cursor, scope: '..' }, 400);
  assert.equal(await readFile(calls, 'utf8'), 'read\n'.repeat(4));
  await writeFile(clock, String(now + 59_999));
  assert.deepEqual(await probe(body), ok);
  assert.equal(await readFile(calls, 'utf8'), 'read\n'.repeat(4));
  await writeFile(clock, String(now + 60_000));
  assert.deepEqual(await probe(body), ok);
  assert.equal(await readFile(calls, 'utf8'), 'read\n'.repeat(5));
  assert.equal(await readFile(env.SUBSET_USAGE_PROFILES_FILE, 'utf8'), '[]');
  for (const file of [join(config, 'usage-accounts.json'), join(data, 'usage-measures.json'), join(data, 'usage-history.json')]) {
    await assert.rejects(stat(file), { code: 'ENOENT' });
  }
  const { id } = await api('/api/profiles', 'POST', cursor, 201);
  const profile = (await api('/api/profiles')).profiles[0];
  assert.deepEqual(profile.credentials, cursor.credentials);
  assert.equal(profile.scope, cursor.scope);
  const path = '/api/profiles/' + id;
  await api(path, 'PATCH', { hidden: 'yes' }, 400);
  await api(path, 'PATCH', { default: true }, 400);
  await api(path, 'PATCH', { label: 'Test', hidden: true, pinned: true });
  assert.deepEqual(await api(path, 'PATCH', {}), { id, label: '', hidden: true, pinned: true });
  const [marked] = (await api('/api/status')).accounts;
  assert.deepEqual([marked.id, marked.hidden, marked.pinned, marked.spend.used], [id, true, true, 0.15]);
  const added = await api('/api/profiles', 'POST', body, 201);
  const read = async () => (await api('/api/status')).accounts.find((item) => item.id === added.id);
  assert.equal((await read()).state, 'ok');
  const file = join(config, 'usage-accounts.json');
  const updated = JSON.parse(await readFile(file, 'utf8'));
  updated.accounts[0].credentials.key = 'OPENROUTER_REFUSED';
  await writeFile(file, JSON.stringify(updated));
  assert.equal((await read()).errors[0].kind, 'provider_down');
  const devin = { provider: 'devin', credentials: { key: 'DEVIN_KEY' } };
  assert.deepEqual(await probe(devin), { state: 'ok', errors: [], gives: ['quota'] });
  await api('/api/profiles', 'POST', devin, 201);
  const echoed = (await api('/api/status')).accounts.find((item) => item.provider === 'devin');
  assert.deepEqual([echoed.state, echoed.plan, echoed.email], ['ok', null, null]);
  assert.doesNotMatch(server.stderr() + server.stdout(), /test-api-token/);
});

test('the two account caps return distinct public errors', async (t) => {
  const { config, start } = await sandbox(t, Array.from({ length: 20 }, (_, i) => ({ id: 'old_' + i, codexHome: '/test/' + i })));
  const server = await start();
  await server.signIn();
  const refused = async (body, limit) => {
    const response = await server.request('/api/profiles', 'POST', body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: `The dashboard already has ${limit} accounts.` });
  };
  await refused({ provider: 'amp' }, 20);
  await writeFile(join(config, 'usage-accounts.json'), JSON.stringify({ schemaVersion: 1,
    accounts: Array.from({ length: 30 }, (_, i) => ({ id: 'future_' + i, provider: 'future' })) }));
  await refused({ provider: 'openrouter', credentials: { key: 'OPENROUTER_KEY' } }, 50);
  assert.equal(server.stderr(), '');
});
