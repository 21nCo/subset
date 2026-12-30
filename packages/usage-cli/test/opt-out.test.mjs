// Turning local sign-ins off while a refresh is waiting: made-up programs, homes and tokens only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cookieOf, exchange, hostDirectory, linkIn, noDevFn, startServe } from './serve-fixture.mjs';

const preload = `
import child from 'node:child_process';
import fs from 'node:fs';
import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname } from 'node:path';
const { CALLS } = process.env;
const log = (line) => fs.appendFileSync(CALLS, line + '\\n');
const { execFile } = child;
child.execFile = (file, args, options, done) => {
  if (file !== '/usr/bin/security') return execFile(file, args, options, done);
  setImmediate(done, new Error('No fixture keychain'));
  return {};
};
const { open, stat } = files;
files.stat = async (path, ...rest) => {
  if (basename(String(path)) === 'chat' && fs.existsSync(CALLS + '.pause-stat')) {
    log('stat chat');
    while (fs.existsSync(CALLS + '.pause-stat')) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return stat(path, ...rest);
};
files.open = (path, ...rest) => {
  if (String(path).endsWith('.credentials.json')) log('sign-in ' + basename(dirname(path)));
  return open(path, ...rest);
};
syncBuiltinESMExports();
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://api.anthropic.com/api/oauth/usage') throw new Error('Unexpected fixture request');
  log('request ' + init.headers.Authorization.replace('Bearer test-api-token-', ''));
  while (fs.existsSync(CALLS + '.pause-request')) await new Promise((resolve) => setTimeout(resolve, 20));
  return Response.json({ five_hour: { utilization: 40, resets_at: '2030-01-01T00:00:00Z' } });
};
`;
const claudeProgram = `#!/bin/sh
name=$(basename "$CLAUDE_CONFIG_DIR")
echo "status $name" >> "$CALLS"
while [ -f "$CALLS.pause-status" ]; do sleep 0.02; done
case "$name" in
  key) echo '{"loggedIn":true,"authMethod":"api_key"}' ;;
  out) echo '{"loggedIn":false}' ;;
  *) echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"next@example.test"}' ;;
esac
`;
const codexProgram = `#!/usr/bin/env node
const fs = require('node:fs');
const { basename } = require('node:path');
const { createInterface } = require('node:readline');
const { CALLS, CODEX_HOME } = process.env;
const name = basename(CODEX_HOME);
const pause = CALLS + '.pause-codex';
const paused = (method) => fs.existsSync(pause) && fs.readFileSync(pause, 'utf8') === method;
const accounts = { apikey: { type: 'apiKey' }, none: null };
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  fs.appendFileSync(CALLS, 'codex ' + (name.startsWith('chatgpt_') ? 'new-login' : name) + ' ' + method + '\\n');
  while (paused(method)) await new Promise((resolve) => setTimeout(resolve, 20));
  const result = method === 'account/read'
    ? { account: name in accounts ? accounts[name] : { type: 'chatgpt', email: name + '@example.test', planType: 'plus' }, ...(name === 'shared' ? { workspaceRouting: { chatgptAccountId: 'ws_shared' } } : {}) }
    : method === 'account/rateLimits/read' ? { rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1900000000 } } }
      : method === 'account/rateLimitResetCredit/consume' ? { outcome: 'reset' } : {};
  console.log(JSON.stringify({ id, result }));
});
`;

async function fixture(t, profiles) {
  const root = await mkdtemp(join(tmpdir(), 'subset-usage-opt-out-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [home, bin, config, data, web] = ['home', 'bin', 'config', 'data', 'web'].map((name) => join(root, name));
  const connected = join(data, 'codex-accounts', 'connected');
  for (const directory of [bin, config, web, connected, ...['live', 'key', 'out', 'chat', 'apikey', 'none'].map((name) => join(home, name))]) {
    await mkdir(directory, { recursive: true });
  }
  for (const name of ['live', 'key', 'out']) {
    await writeFile(join(home, name, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'test-api-token-' + name } }));
  }
  await writeFile(join(web, 'index.html'), '<title>Usage</title>');
  await writeFile(join(root, 'preload.mjs'), preload);
  await writeFile(join(bin, 'claude'), claudeProgram, { mode: 0o700 });
  await writeFile(join(bin, 'codex'), codexProgram, { mode: 0o700 });
  const calls = join(root, 'calls');
  await writeFile(calls, '');
  const profilesFile = join(config, 'profiles.json');
  const preferences = join(config, 'usage-preferences.json');
  await writeFile(profilesFile, JSON.stringify(profiles({ home, data, connected })));
  await writeFile(preferences, JSON.stringify({ localCredentials: true, defaultClaudeDismissed: true }));
  const env = { HOME: home, XDG_CONFIG_HOME: config, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, CALLS: calls,
    SUBSET_USAGE_PROFILES_FILE: profilesFile, SUBSET_USAGE_DATA_DIR: data, SUBSET_USAGE_WEB_DIR: web,
    CLAUDE_CONFIG_DIR: join(home, 'default'), CODEX_HOME: join(home, 'chat'), NODE_OPTIONS: '--import=' + join(root, 'preload.mjs') };
  const lines = async () => (await readFile(calls, 'utf8')).split('\n').filter(Boolean);
  return {
    data, env, lines, clear: () => writeFile(calls, ''),
    pause: (what, method = '') => writeFile(`${calls}.pause-${what}`, method),
    resume: (what) => rm(`${calls}.pause-${what}`, { force: true }),
    async started(...wanted) {
      for (let tries = 0; ; tries++) {
        const seen = await lines();
        if (wanted.every((line) => seen.includes(line))) return;
        assert.ok(tries < 400, 'Never started: ' + wanted.filter((line) => !seen.includes(line)));
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    setLocal: (on) => writeFile(preferences, JSON.stringify({ localCredentials: on, defaultClaudeDismissed: true })),
    async serve() {
      const server = await startServe({ ...env, NODE_OPTIONS: noDevFn + ' ' + env.NODE_OPTIONS });
      t.after(() => server.stop());
      assert.ok(await server.signIn());
      return {
        async status() {
          const response = await server.request('/api/status');
          assert.equal(response.status, 200);
          return response.json();
        },
        post: (path, body) => server.request(path, 'POST', body),
        async local(on) { assert.equal((await server.request('/api/preferences', 'PUT', { localCredentials: on })).status, 200); },
      };
    },
  };
}
const claudeProfile = (home, data, name) => ({ id: name, label: '', provider: 'claude-code', claudeConfigDir: join(home, name),
  snapshotFile: join(data, 'usage-snapshots', name + '.json') });

test('switching off during the Claude status call reads no sign-in and sends no request', { timeout: 40_000 }, async (t) => {
  const f = await fixture(t, ({ home, data }) => ['live', 'key', 'out'].map((name) => claudeProfile(home, data, name)));
  const page = await f.serve();
  await f.pause('status');
  const late = page.status();
  try {
    await f.started('status live', 'status key', 'status out');
    await page.local(false);
  } finally { await f.resume('status'); }
  const answer = await late;
  assert.equal(answer.localSignInsOff, true);
  assert.doesNotMatch(JSON.stringify(answer), /next@example\.test/);
  assert.deepEqual((await f.lines()).filter((line) => !line.startsWith('status ')), []);

  // On again: only the subscription account is read. A signed-out or API-key account stops at its status.
  await page.local(true);
  await f.clear();
  const { accounts } = await page.status();
  assert.deepEqual(accounts.map(({ id, state }) => [id, state]), [['live', 'ok'], ['key', 'unsupported'], ['out', 'unauthorized']]);
  assert.deepEqual((await f.lines()).filter((line) => !line.startsWith('status ')), ['sign-in live', 'request live']);
});

test('switching off during a Codex call stops before the next one, for every use of that sign-in', { timeout: 60_000 }, async (t) => {
  const f = await fixture(t, ({ home, connected }) => [
    ...['chat', 'apikey', 'none'].map((name) => ({ id: name, label: '', codexHome: join(home, name) })),
    { id: 'connected', label: '', codexHome: connected, managed: true },
  ]);
  const page = await f.serve();
  const reset = { idempotencyKey: '00000000-0000-4000-8000-000000000001' };
  const local = (lines) => lines.filter((line) => !line.startsWith('codex connected '));
  // Each of these is under way in `method` when the switch goes off.
  for (const [method, path] of [['initialize'], ['account/read'], ['initialize', 'chat/reset'], ['account/rateLimits/read', 'chat/reset'],
    ['initialize', 'current'], ['account/read', 'current']]) {
    await page.local(true);
    await f.clear();
    await f.pause('codex', method);
    const late = path ? page.post('/api/profiles/' + path, path === 'current' ? undefined : reset) : page.status();
    let before;
    try {
      await f.started(...(path ? ['chat'] : ['chat', 'apikey', 'none']).map((name) => `codex ${name} ${method}`));
      await page.local(false);
      before = local(await f.lines());
    } finally { await f.resume('codex'); }
    const answer = await late;
    assert.deepEqual(local(await f.lines()), before, method + ' ' + path);
    if (path) {
      assert.equal(answer.status, 400);
      assert.match((await answer.json()).error, /local sign-ins in Settings/);
    } else {
      assert.equal(answer.localSignInsOff, true);
      assert.doesNotMatch(JSON.stringify(answer), /chat@example\.test/);
      assert.equal(answer.accounts.find(({ id }) => id === 'connected').windows.length, 1);
    }
  }
  await page.local(true);
  await f.clear();
  const { accounts } = await page.status();
  assert.deepEqual(accounts.slice(0, 3).map(({ id, state }) => [id, state]), [['chat', 'ok'], ['apikey', 'unsupported'], ['none', 'unauthorized']]);
  assert.deepEqual((await f.lines()).filter((line) => line.endsWith('/rateLimits/read') && !line.includes('connected')), ['codex chat account/rateLimits/read']);
});

for (const { action, account, path, input } of [
  { action: 'using a reset', account: 'chat', path: '/api/profiles/chat/reset', input: { idempotencyKey: '00000000-0000-4000-8000-000000000001' } },
  { action: 'starting a sign-in', account: 'new-login', path: '/api/connections', input: { label: 'Test account' } }
]) {
  test(`revoking a browser while Codex starts prevents it from ${action}`, { timeout: 40_000 }, async (t) => {
    const f = await fixture(t, ({ home }) => [{ id: 'chat', label: '', codexHome: join(home, 'chat') }]);
    const server = await startServe({ ...f.env, NODE_OPTIONS: noDevFn + ' ' + f.env.NODE_OPTIONS });
    t.after(() => server.stop());
    assert.ok(await server.signIn());

    const second = spawnSync(process.execPath, ['src/server.mjs', 'serve', '--no-open'], {
      cwd: hostDirectory, env: server.env, encoding: 'utf8', timeout: 10_000
    });
    assert.equal(second.status, 0, second.stderr);
    const grant = await exchange(linkIn(second.stdout));
    assert.equal(grant.status, 200);
    const guest = { 'X-Subset-Request': '1', Cookie: cookieOf(grant), 'X-Subset-Session': (await grant.json()).session };
    await f.pause('codex', 'initialize');
    const late = server.request(path, 'POST', input, server.base, guest);
    try {
      await f.started(`codex ${account} initialize`);
      const removed = await server.request('/api/browsers', 'DELETE', { confirmation: 'others' });
      assert.equal(removed.status, 200);
      assert.equal((await removed.json()).removed.length, 1);
    } finally { await f.resume('codex'); }
    assert.equal((await late).status, 401);
    assert.deepEqual(await f.lines(), [`codex ${account} initialize`]);
  });
}

test('switching off just before a Codex reset starts never starts Codex', { timeout: 40_000 }, async (t) => {
  const f = await fixture(t, ({ home }) => [{ id: 'chat', label: '', codexHome: join(home, 'chat') }]);
  const page = await f.serve();
  await f.pause('stat');
  const late = page.post('/api/profiles/chat/reset', { idempotencyKey: '00000000-0000-4000-8000-000000000001' });
  try {
    await f.started('stat chat');
    await page.local(false);
  } finally { await f.resume('stat'); }
  const answer = await late;
  assert.equal(answer.status, 400);
  assert.match((await answer.json()).error, /local sign-ins in Settings/);
  assert.deepEqual((await f.lines()).filter((line) => line.startsWith('codex ')), []);
});

test('an account change found while switching off keeps the earlier account\'s snapshot hidden', { timeout: 60_000 }, async (t) => {
  const f = await fixture(t, ({ home, data }) => [claudeProfile(home, data, 'live')]);
  const collect = () => {
    const result = spawnSync(process.execPath, ['src/server.mjs', 'collect', '--account', 'live'], { cwd: hostDirectory, encoding: 'utf8', timeout: 10_000,
      env: { ...f.env, CLAUDE_CONFIG_DIR: join(f.env.HOME, 'live') }, input: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 10, resets_at: 1900000000 } } }) });
    assert.equal(result.status, 0, result.stderr);
  };
  collect();
  const identities = join(f.data, 'claude-identities.json');
  const seen = (email) => writeFile(identities, JSON.stringify({ live: { email, since: 0 } }));
  const during = async (read) => {
    await f.setLocal(true);
    await f.clear();
    await f.pause('request');
    const late = read();
    try { await f.started('request live'); await f.setLocal(false); } finally { await f.resume('request'); }
    return (await late).accounts[0].windows.length;
  };
  const command = async () => {
    const child = spawn(process.execPath, ['src/server.mjs', 'status'], { cwd: hostDirectory, env: f.env, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    return JSON.parse(output);
  };
  // The same account as before: its collected quota stays visible.
  await seen('next@example.test');
  assert.equal(await during(command), 1);
  await seen('earlier@example.test');
  assert.equal(await during(command), 0);
  const page = await f.serve();
  assert.equal(await during(page.status), 0);
  assert.equal((await page.status()).accounts[0].windows.length, 0);
  // The time of the change is kept. The address read after the switch went off is not.
  assert.doesNotMatch(await readFile(identities, 'utf8'), /next@example\.test/);
  collect();
  assert.equal((await page.status()).accounts[0].windows.length, 1);
});

test('switching off hides a login shared by a hidden account and a visible one, also during a read', { timeout: 40_000 }, async (t) => {
  const f = await fixture(t, ({ home }) => [
    { id: 'shared', label: '', codexHome: join(home, 'shared'), hidden: true },
    { id: 'pi_login', label: '', provider: 'pi', managed: false, login: 'chatgpt', dataDir: join(home, 'pi') },
  ]);
  for (const name of ['shared', 'pi']) await mkdir(join(f.env.HOME, name));
  const claims = { 'https://api.openai.com/profile': { email: 'shared@example.test' }, 'https://api.openai.com/auth': { chatgpt_account_id: 'ws_shared', chatgpt_plan_type: 'plus' } };
  // Expired, so the Pi login itself is never sent.
  await writeFile(join(f.env.HOME, 'pi', 'auth.json'), JSON.stringify({ 'openai-codex': { type: 'oauth',
    access: ['test', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'test'].join('.'), expires: Date.now() - 60_000 } }));
  const page = await f.serve();
  const shown = ({ accounts }) => accounts.map(({ id, hidden, sameAs, windows }) => [id, !!hidden, sameAs, windows.length]);
  await f.pause('codex', 'account/rateLimits/read');
  const late = page.status();
  try {
    await f.started('codex shared account/rateLimits/read');
    await page.local(false);
  } finally { await f.resume('codex'); }
  for (const answer of [await late, await page.status()]) {
    assert.equal(answer.localSignInsOff, true);
    assert.deepEqual(shown(answer), [['shared', true, undefined, 0], ['pi_login', false, undefined, 0]]);
    assert.doesNotMatch(JSON.stringify(answer), /shared@example\.test/);
  }

  await page.local(true);
  assert.deepEqual(shown(await page.status()), [['shared', true, undefined, 1], ['pi_login', false, 'shared', 1]]);
  // The reading is kept once, under the account it came from.
  const history = await readFile(join(f.data, 'usage-history.json'), 'utf8');
  assert.match(history, /shared/);
  assert.doesNotMatch(history, /pi_login/);
});

test('hiding either of two tools with one login keeps the other under Claude or ChatGPT', { timeout: 60_000 }, async (t) => {
  const f = await fixture(t, () => []);
  const claims = { 'https://api.openai.com/profile': { email: 'both@example.test' }, 'https://api.openai.com/auth': { chatgpt_account_id: 'ws_both' } };
  const access = ['test', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'test'].join('.');
  // The Claude login reads the made-up quota. The ChatGPT login has expired, so it is never sent and its reading names no service.
  for (const [login, service, keys, expires, windows] of [
    ['claude', 'claude-code', { pi: 'anthropic', opencode: 'anthropic' }, Date.now() + 3_600_000, 1],
    ['chatgpt', 'codex-chatgpt', { pi: 'openai-codex', opencode: 'openai' }, Date.now() - 60_000, 0],
  ]) {
    for (const [tool, key] of Object.entries(keys)) {
      await mkdir(join(f.env.HOME, tool), { recursive: true });
      await writeFile(join(f.env.HOME, tool, 'auth.json'), JSON.stringify({ [key]: { type: 'oauth', access, expires } }));
    }
    for (const hidden of ['pi', 'opencode']) {
      await writeFile(f.env.SUBSET_USAGE_PROFILES_FILE, JSON.stringify(Object.keys(keys).map((tool) => (
        { id: tool, label: '', provider: tool, managed: false, login, dataDir: join(f.env.HOME, tool), ...(tool === hidden ? { hidden: true } : {}) }))));
      const run = spawnSync(process.execPath, ['src/server.mjs', 'status'], { cwd: hostDirectory, encoding: 'utf8', timeout: 20_000, env: f.env });
      assert.equal(run.status, 0, run.stderr);
      const second = JSON.parse(run.stdout).accounts.find(({ id }) => id === 'opencode');
      assert.deepEqual([second.sameAs, !!second.hidden, second.service, second.windows.length], ['pi', hidden === 'opencode', service, windows], `${login}, ${hidden} hidden`);
    }
  }
});
