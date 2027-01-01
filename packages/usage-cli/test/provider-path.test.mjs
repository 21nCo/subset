import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { isUsageStatus } from '@subset.dev/usage-core';
import { hostDirectory, noDevFn, startServe } from './serve-fixture.mjs';

const start = Date.parse('2026-12-05T12:00:00Z');
const later = start + 6 * 60_000;
const iso = (at) => new Date(at).toISOString();
const run = promisify(execFile);
const variables = ['OPENROUTER_TEST_ALPHA', 'OPENROUTER_TEST_BETA'];
const keys = ['test-api-token-alpha', 'test-api-token-beta'];
const privateText = /test-api-token-alpha|test-api-token-beta/;
const profiles = ['Alpha', 'Beta'].map((label, i) => ({
  provider: 'openrouter', label, credentials: { key: variables[i] }, scope: label.toLowerCase(),
}));

async function usageFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'subset-openrouter-path-'));
  const config = join(root, 'config');
  const data = join(root, 'data');
  const web = join(root, 'web');
  const clock = join(root, 'clock');
  const accounts = join(config, 'usage-accounts.json');
  const network = join(root, 'network.mjs');
  try {
    await Promise.all([mkdir(config), mkdir(data), mkdir(web)]);
    await Promise.all([
      writeFile(join(config, 'usage-preferences.json'), JSON.stringify({ localCredentials: false, defaultClaudeDismissed: true })),
      writeFile(join(web, 'index.html'), '<!doctype html><title>Usage</title>'),
      writeFile(clock, String(start)),
      // Use only declared provider calls. Echo the credential in the failed response to exercise redaction.
      writeFile(network, `import { readFileSync } from 'node:fs';
Date.now = () => Number(readFileSync(process.env.SUBSET_TEST_CLOCK, 'utf8'));
performance.now = () => Date.now();
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.origin !== 'https://openrouter.ai' || url.search || init.method !== 'GET') throw new Error('Unexpected request');
  const authorization = new Headers(init.headers).get('authorization');
  const alpha = authorization === 'Bearer ' + process.env.OPENROUTER_TEST_ALPHA;
  if (!alpha && authorization !== 'Bearer ' + process.env.OPENROUTER_TEST_BETA) throw new Error('Unexpected credential');
  const changed = Date.now() >= ${later};
  const answer = (data) => Response.json({ data });
  switch (url.pathname) {
    case '/api/v1/credits': return answer({ total_credits: (alpha ? 21 : 31) + Number(changed), total_usage: 10 });
    case '/api/v1/key': return answer({ is_management_key: true });
    case '/api/v1/activity':
      if (alpha && changed) return Response.json({ error: { message: authorization } }, {
        status: 429, headers: { 'X-RateLimit-Reset': String(${later} + 3_600_000) },
      });
      return answer([{ date: '2026-12-04', usage: 1 }, { date: '2026-12-04', usage: alpha ? 3 : changed ? 7 : 5 }]);
    case '/api/v1/workspaces/' + (alpha ? 'alpha' : 'beta') + '/budgets':
      return answer([{ id: 'workspace-budget', name: 'Workspace budget', reset_interval: 'monthly', limit_usd: alpha ? 60 : 70 }]);
    default: throw new Error('Unexpected OpenRouter path');
  }
};
`),
    ]);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  const env = {
    HOME: root,
    PATH: process.env.PATH,
    NODE_OPTIONS: `${noDevFn} --import=${pathToFileURL(network).href}`,
    SUBSET_USAGE_PROFILES_FILE: join(config, 'codex-profiles.json'),
    SUBSET_USAGE_DATA_DIR: data,
    SUBSET_USAGE_WEB_DIR: web,
    SUBSET_TEST_CLOCK: clock,
    [variables[0]]: keys[0], [variables[1]]: keys[1],
  };
  let server;
  t.after(async () => {
    try { await server?.stop(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  return { accounts, clock, env, serve: async () => (server = await startServe(env)) };
}

async function mcpStatus(env) {
  const child = spawn(process.execPath, ['dist/cli.mjs', 'mcp'], {
    cwd: hostDirectory, env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 10_000,
  });
  const exited = once(child, 'close');
  const input = createInterface({ input: child.stdout });
  const lines = input[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const send = (frame) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  const reply = async (id) => {
    const line = await lines.next();
    assert.equal(line.done, false, 'MCP closed before replying');
    assert.doesNotMatch(line.value, privateText);
    const frame = JSON.parse(line.value);
    assert.equal(frame.id, id);
    assert.equal(frame.error, undefined);
    return frame.result;
  };
  try {
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } } });
    await reply(1);
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'usage_status', arguments: { provider: 'openrouter' } } });
    const result = await reply(2);
    child.stdin.end();
    assert.deepEqual(await exited, [0, null]);
    assert.equal((await lines.next()).done, true);
    assert.doesNotMatch(stderr, privateText);
    assert.equal(result.isError, undefined);
    return result;
  } finally {
    input.close();
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  }
}

function assertInitialStatus(status) {
  assert.ok(isUsageStatus(status));
  assert.deepEqual(status.accounts.map(({ label, state, measures }) => [label, state, measures.map((measure) =>
    [measure.type, measure.type === 'budget' ? measure.limit : measure.amount])]), [
    ['Alpha', 'ok', [['credit', 11], ['spend', 4], ['budget', 60]]],
    ['Beta', 'ok', [['credit', 21], ['spend', 6], ['budget', 70]]],
  ]);
}

test('OpenRouter connects two accounts through local setup, status, the built CLI and MCP', { timeout: 35_000 }, async (t) => {
  const { accounts, clock, env, serve } = await usageFixture(t);
  const server = await serve();
  await server.signIn();
  async function request(path, method = 'GET', body, status = 200) {
    const response = await server.request(path, method, body);
    const raw = await response.text();
    assert.doesNotMatch(raw, privateText);
    assert.equal(response.status, status, `${method} ${path}`);
    return JSON.parse(raw);
  }

  const available = await request('/api/variables');
  assert.deepEqual([...available.openrouter.key].sort(), variables);
  const checked = await request('/api/profiles/check', 'POST', profiles[0]);
  assert.equal(checked.state, 'ok');
  assert.deepEqual(checked.errors, []);
  assert.deepEqual([...checked.gives].sort(), ['budget', 'credit', 'spend']);
  assert.deepEqual(await request('/api/profiles/check', 'POST', profiles[0]), checked);
  assert.deepEqual((await request('/api/profiles')).profiles, []);
  await assert.rejects(readFile(accounts, 'utf8'), { code: 'ENOENT' });

  const saved = [];
  for (const profile of profiles) saved.push(await request('/api/profiles', 'POST', profile, 201));
  assert.notEqual(saved[0].id, saved[1].id);
  const listed = (await request('/api/profiles')).profiles;
  assert.deepEqual(listed.map(({ provider, label, credentials, scope }) => ({ provider, label, credentials, scope })), profiles);
  const stored = await readFile(accounts, 'utf8');
  assert.doesNotMatch(stored, privateText);
  assert.deepEqual(JSON.parse(stored).accounts.map(({ credentials }) => credentials.key), variables);

  // These names and states are the account data sent to the dashboard.
  assertInitialStatus(await request('/api/status'));
  const cli = await run(process.execPath, ['dist/cli.mjs', 'status', '--json'], { cwd: hostDirectory, env, timeout: 10_000 });
  assert.doesNotMatch(cli.stdout + cli.stderr, privateText);
  assertInitialStatus(JSON.parse(cli.stdout));
  const mcp = await mcpStatus(env);
  assertInitialStatus(mcp.structuredContent);
  assert.match(mcp.content[0].text, /Alpha \(openrouter; ok/);
  assert.match(mcp.content[0].text, /Beta \(openrouter; ok/);

  await writeFile(clock, String(later));
  const { accounts: [alpha, beta] } = await request('/api/status');
  assert.deepEqual([alpha.label, alpha.state, alpha.nextReadAt], ['Alpha', 'partial', iso(later + 3_600_000)]);
  assert.equal(alpha.errors[0].kind, 'rate_limited');
  assert.equal(alpha.measures.find(({ type }) => type === 'credit').amount, 12);
  assert.deepEqual(alpha.measures.filter(({ type }) => type === 'spend').map(({ amount, asOf }) => [amount, asOf]), [[4, iso(start)]]);
  assert.deepEqual([beta.label, beta.state, beta.observedAt, beta.nextReadAt], ['Beta', 'ok', iso(later), null]);
  assert.equal(beta.measures.find(({ type }) => type === 'spend').amount, 8);
  const history = await request('/api/measure-history');
  assert.deepEqual(history.series[alpha.id].spend.days, [{ date: '2026-12-04', amount: 4, basis: 'reported' }]);
  assert.deepEqual(history.series[beta.id].spend.days, [{ date: '2026-12-04', amount: 8, basis: 'reported' }]);
  const retry = later + 6 * 60_000;
  await writeFile(clock, String(retry));
  const refreshed = (await request('/api/status')).accounts;
  assert.equal(refreshed[0].observedAt, iso(later));
  assert.equal(refreshed[0].nextReadAt, alpha.nextReadAt);
  assert.equal(refreshed[1].observedAt, iso(retry));
  assert.doesNotMatch(server.stdout() + server.stderr(), privateText);
});
