import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createReader, createThrottle, withDeadline } from '../src/reads.mjs';

const good = (used) => ({ state: 'ok', observedAt: '2026-10-01T00:00:00.000Z', used, errors: [] });
const failed = (code, extra = {}) => ({ state: 'unavailable', observedAt: null, errors: [{ code }], ...extra });

function clocked() {
  let time = 1_000_000;
  const reads = [];
  const throttled = createThrottle({ now: () => time });
  return { reads, throttled, pass: (ms) => { time += ms; }, read: (result, interval = 60_000) => throttled('key', interval, async () => { reads.push(result); return result; }) };
}

test('concurrent reads share one, and a good result is reused for its interval', async () => {
  const { reads, read, pass } = clocked();
  const results = await Promise.all([1, 2, 3].map((used) => read(good(used))));
  assert.deepEqual(results.map((result) => result.used), [1, 1, 1]);
  pass(59_999);
  assert.equal((await read(good(4))).used, 1);
  pass(1);
  assert.equal((await read(good(5))).used, 5);
  assert.equal(reads.length, 2);
});

test('a rate-limited read is not repeated until the cooldown ends, and keeps the last good result', async () => {
  const { reads, read, pass } = clocked();
  await read(good(1));
  pass(60_000);
  assert.equal((await read(failed('rate_limited'))).used, 1);
  pass(299_999);
  assert.equal((await read(good(2))).used, 1);
  assert.equal(reads.length, 2);
  pass(1);
  assert.equal((await read(good(3))).used, 3);

  const fresh = clocked();
  await fresh.read(failed('codex_rate_limited', { retryAfterMs: 90_000 }));
  fresh.pass(89_999);
  assert.equal((await fresh.read(good(1))).errors[0].code, 'codex_rate_limited');
  fresh.pass(1);
  assert.equal((await fresh.read(good(1))).used, 1);
});

test('another failure is reused for a minute, or the interval when that is shorter', async () => {
  for (const [interval, kept] of [[300_000, 60_000], [30_000, 30_000]]) {
    const { reads, read, pass } = clocked();
    await read(failed('request_failed'), interval);
    pass(kept - 1);
    assert.equal((await read(good(1), interval)).errors[0].code, 'request_failed');
    assert.equal(reads.length, 1);
    pass(1);
    assert.equal((await read(good(1), interval)).used, 1);
  }
});

test('a forgotten key is read again, and a read already running does not store its result', async () => {
  const throttled = createThrottle();
  let finish;
  const running = throttled('key', 60_000, () => new Promise((resolve) => { finish = resolve; }));
  throttled.forget('key');
  assert.equal((await throttled('key', 60_000, async () => good(2))).used, 2);
  finish(good(1));
  assert.equal((await running).used, 1);
  assert.equal((await throttled('key', 60_000, async () => good(3))).used, 2);
});

test('a read past its deadline gives the late answer, and its result is still kept', async () => {
  const throttled = createThrottle();
  let finish;
  const slow = throttled('key', 60_000, () => new Promise((resolve) => { finish = resolve; }));
  assert.equal(await withDeadline(slow, 10, () => 'late'), 'late');
  finish(good(1));
  await slow;
  assert.equal((await throttled('key', 60_000, async () => good(2))).used, 1);
  assert.equal(await withDeadline(Promise.resolve('read'), 10_000, () => 'late'), 'read');
  await assert.rejects(withDeadline(Promise.reject(new Error('failed')), 10_000, () => 'late'), /failed/);
});

test('fallback quota does not move the timestamp on the primary account’s spend', async () => {
  const { withFallback } = await import('../src/reads.mjs');
  const owner = { ...good(20), windows: [], spend: { used: 10, limit: null, includedUsed: null,
    periodStart: '2026-10-01', periodEnd: '2026-11-01' }, source: 'Primary' };
  const other = { ...good(30), observedAt: '2026-10-02T00:00:00.000Z', windows: [{ usedPercent: 30 }] };
  const result = await withFallback(owner, async () => other, 'another CLI');
  assert.equal(result.observedAt, other.observedAt);
  assert.equal(result.measures[0].asOf, owner.observedAt);
  assert.equal(result.measures[0].amount, owner.spend.used);
});

test('a missing Claude sign-in is reused for a minute before prompting for access again', async () => {
  let now = 0;
  let calls = 0;
  const throttle = createThrottle({ now: () => now });
  const read = () => throttle('claude', 300_000, async () => {
    calls++;
    return { observedAt: null, state: 'unavailable', errors: [] };
  }, { unobservedMs: 60_000 });
  assert.equal((await read()).observedAt, null);
  now = 59_999;
  await read();
  assert.equal(calls, 1);
  now++;
  await read();
  assert.equal(calls, 2);
});

test('a Codex logout clears the last account and permits another read immediately', async () => {
  const { normalizeCodexRead } = await import('@subset.dev/usage-core/codex');
  const { read, pass } = clocked();
  await read({ ...good(40), provider: 'codex-chatgpt', email: 'example@example.com', windows: [{ usedPercent: 40 }] }, 30_000);
  pass(30_000);
  const logout = normalizeCodexRead({ id: 'a', label: '' }, { account: null }, null, new Date());
  logout.errors[0].kind = 'key_rejected';
  const result = await read(logout, 30_000);
  assert.deepEqual(result.windows, []);
  assert.equal(result.email, null);
  assert.equal(result.observedAt, null);
  assert.equal(result.nextReadAt, null);
  assert.equal((await read(good(50), 30_000)).used, 50);
});

test('a read queued while local sign-ins were on checks permission again before starting', async () => {
  const { createReader } = await import('../src/reads.mjs');
  let enabled = true;
  let readsWithSignIn = 0;
  const reader = createReader({ lookup: () => ({ kind: 'present', minIntervalMs: 1, cacheKey: () => null,
    async read(_profile, context) {
      if (context.localCredentials) readsWithSignIn++;
      return good(1);
    } }) });
  const hold = Promise.withResolvers();
  const active = Array.from({ length: 4 }, () => reader.schedule(() => hold.promise));
  const queued = reader.read({ id: 'a', label: '', provider: 'pi' },
    { localCredentials: true, canReadLocal: async () => enabled });
  enabled = false;
  hold.resolve();
  await Promise.all([...active, queued]);
  assert.equal(readsWithSignIn, 0);
});

test('setting the computer\'s clock changes neither the age of a read nor a wait', async () => {
  let wall = Date.parse('2026-10-01T12:00:00Z'), even = 0, count = 0;
  const throttled = createThrottle({ now: () => wall, clock: () => even });
  const read = (key, result) => throttled(key, 60_000, async () => { count++; return result; });
  await read('good', good(1));
  const waiting = await read('limited', failed('rate_limited'));
  assert.equal(waiting.nextReadAt, '2026-10-01T12:05:00.000Z');
  for (const jump of [-86_400_000, 2 * 86_400_000]) {
    wall += jump;
    assert.equal((await read('good', good(2))).used, 1);
    await read('limited', good(2));
    assert.equal(count, 2);
  }
  wall -= 2 * 86_400_000;
  even = 60_000;
  assert.equal((await read('good', good(3))).used, 3);
  even = 300_000;
  assert.equal((await read('limited', good(3))).used, 3);
});

test('a new Codex sign-in is read at once, in the same folder and in the keychain', async (t) => {
  const { adapter } = await import('../../usage/dist/providers/codex-chatgpt/read.js');
  const codexHome = await mkdtemp(join(tmpdir(), 'usage-codex-'));
  t.after(() => rm(codexHome, { recursive: true, force: true }));
  const write = (file, text) => writeFile(join(codexHome, file), text);
  let count = 0, even = 0;
  const reader = createReader({ clock: () => even, lookup: () => ({ ...adapter, read: async () => ({ ...good(++count), windows: [] }) }) });
  const profile = { id: 'one', label: 'One', provider: 'codex-chatgpt', codexHome };
  const read = async (localCredentials = true) => (await reader.read(profile, { localCredentials })).used;
  await write('auth.json', '{"made-up":"first"}');
  assert.deepEqual([await read(), await read()], [1, 1]);
  await write('auth.json', '{"made-up":"another"}');
  assert.deepEqual([await read(), await read()], [2, 2]);
  await write('config.toml', 'model = "example"\n');
  assert.deepEqual([await read(), await read()], [3, 3]);
  for (const store of ['keyring', 'auto']) {
    await write('config.toml', `cli_auth_credentials_store = "${store}"\n`);
    const before = count;
    assert.deepEqual([await read(), await read()], [before + 1, before + 1], 'callers of the same moment share a read');
    even += 2_000;
    assert.equal(await read(), before + 2);
  }
  await rm(join(codexHome, 'config.toml'));
  await rm(join(codexHome, 'auth.json'));
  const before = count;
  assert.equal(await read(), before + 1);
  even += 2_000;
  assert.equal(await read(), before + 2);
  const ctx = { localCredentials: false };
  assert.equal(await adapter.cacheKey(profile, ctx), JSON.stringify([codexHome, false]));
  await write('auth.json', '{"made-up":"third"}');
  assert.equal(await adapter.cacheKey(profile, ctx), JSON.stringify([codexHome, false]), 'nothing is looked at without the permission');
});
