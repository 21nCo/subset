import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as tick } from 'node:timers/promises';
import { readCursorLocalProfile } from '@subset.dev/usage-core/cursor-local';
import { registry } from '@subset.dev/usage-core/providers/registry';
import { createReader, publicAccounts, withFallback } from '../src/reads.mjs';

const start = Date.parse('2026-12-01T00:00:00Z');
const minute = 60_000;
const iso = (time) => new Date(time).toISOString();
const good = (at, used = 15) => ({ state: 'ok', observedAt: iso(at), windows: [{ usedPercent: used }], errors: [] });
const fail = (kind, code = kind) => ({ state: kind === 'key_rejected' ? 'unauthorized' : 'unavailable',
  observedAt: null, windows: [], errors: [{ code, kind, message: 'Read failed.' }] });
const profile = { id: 'a', label: '', provider: 'openrouter', credentials: { key: 'OPENROUTER_KEY' } };

test('the built CLI reads a synthetic network through a Node preload and keeps retry hints private', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'subset-usage-network-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const profiles = join(dir, 'codex-profiles.json');
  const network = join(dir, 'network.mjs');
  await writeFile(profiles, JSON.stringify([{ provider: 'cursor', id: 'member', credentialEnv: 'CURSOR_TEAM_KEY', cursorUserId: 'user_test' }]));
  await writeFile(join(dir, 'usage-preferences.json'), JSON.stringify({ defaultClaudeDismissed: true }));
  await writeFile(network, `globalThis.fetch = async () => new Response('', { status: 503, headers: { 'Retry-After': '7200' } });`);
  const cli = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
  const before = Date.now();
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(network).href, cli, 'status'], {
    encoding: 'utf8', timeout: 15_000,
    env: { HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'absent'), SUBSET_USAGE_PROFILES_FILE: profiles,
      SUBSET_USAGE_DATA_DIR: dir, CURSOR_TEAM_KEY: 'test-api-token' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /test-api-token|retryAfterMs/);
  const [account] = JSON.parse(result.stdout).accounts;
  assert.equal(account.errors[0].code, 'request_failed');
  assert.equal(account.errors[0].kind, 'provider_down');
  const failedAt = Date.parse(account.nextReadAt) - 7_200_000;
  assert.ok(failedAt >= before && failedAt <= Date.now());
});

function part(callId, answer) {
  return answer.ok ? { callId, measures: [{ id: callId, label: 'Balance', basis: 'provider-reported',
    type: 'credit', unit: 'USD', amount: answer.json.amount, expiresAt: null }] }
    : { callId, measures: [], missing: [{ measure: 'credit', reason: 'failed' }],
      error: { kind: answer.kind, message: 'Read failed.', retryAfterMs: answer.retryAfterMs } };
}

function fixture(provider = profile.provider, calls = ['credits']) {
  let now = start;
  const sent = [];
  const env = { OPENROUTER_KEY: 'test-api-token', AI_GATEWAY_API_KEY: 'test-gateway-key', VERCEL_TOKEN: 'test-team-token' };
  let response = () => Response.json({ amount: 1 });
  const base = registry[provider];
  const adapter = { ...base, read: async (_, ctx) => ({
    parts: await Promise.all(calls.map(async (id) => part(id, await ctx.request(id)))),
  }) };
  const reader = createReader({ now: () => now, env, lookup: () => adapter,
    fetch: async (url) => { sent.push(url); return response(url); } });
  return { read: (p = profile) => reader.read(p), sent, env, pass: (ms) => { now += ms; },
    reply: (fn) => { response = fn; }, interval: base.minIntervalMs };
}

const due = start + 5 * minute;
for (const [name, status, headers, kind, wait] of [
  ['seconds', 429, { 'Retry-After': '22' }, 'rate_limited', 22_000],
  ['HTTP date', 429, { 'Retry-After': new Date(due + 80_000).toUTCString() }, 'rate_limited', 80_000],
  ['Unix seconds', 429, { 'X-RateLimit-Reset': String((due + 88_000) / 1000) }, 'rate_limited', 88_000],
  ['Unix milliseconds', 429, { 'Retry-After': 'later', 'X-RateLimit-Reset': String(due + 1234) }, 'rate_limited', 1234],
  ['several hours', 429, { 'Retry-After': '18000', 'X-RateLimit-Reset': String(due + 1234) }, 'rate_limited', 18_000_000],
  ['24 hour cap', 429, { 'Retry-After': '123456789' }, 'rate_limited', 86_400_000],
  ['no time', 429, {}, 'rate_limited', 5 * minute],
  ['unreadable time', 429, { 'Retry-After': '3.5' }, 'rate_limited', 5 * minute],
  ['503 with Retry-After', 503, { 'Retry-After': '500' }, 'provider_down', 500_000],
  ['refused key', 401, {}, 'key_rejected', 10 * minute],
  ['provider down', 502, {}, 'provider_down', minute],
  ['network failure', null, {}, 'provider_down', minute],
  ['unreadable answer', 200, {}, 'bad_answer', minute],
]) {
  test('waits after ' + name + ', then clears the error on success', async () => {
    const seconds = name === 'Unix seconds';
    const f = fixture(seconds ? 'vercel-ai-gateway' : 'openrouter', seconds ? ['budgets'] : ['credits']);
    const p = seconds ? { ...profile, provider: 'vercel-ai-gateway', scope: 'team_A',
      credentials: { gateway: 'AI_GATEWAY_API_KEY', team: 'VERCEL_TOKEN' } } : profile;
    await f.read(p);
    f.pass(f.interval);
    f.reply(() => {
      if (status === null) throw Error('test-api-token');
      return new Response('unreadable', { status, headers });
    });
    const kept = await f.read(p);
    assert.equal(kept.state, kind === 'key_rejected' ? 'unauthorized' : 'partial');
    assert.equal(kept.errors[0].kind, kind);
    assert.equal(kept.measures[0].amount, 1);
    assert.equal(kept.measures[0].asOf, iso(start));
    assert.equal(kept.observedAt, iso(start));
    assert.equal(kept.nextReadAt, iso(due + wait));
    assert.doesNotMatch(JSON.stringify(kept), /test-api-token|unreadable/);
    f.reply(() => Response.json({ amount: 2 }));
    f.pass(wait - 1);
    assert.deepEqual(await f.read(p), kept);
    assert.equal(f.sent.length, 2);
    f.pass(1);
    const fresh = await f.read(p);
    assert.equal(f.sent.length, 3);
    assert.equal(fresh.measures[0].amount, 2);
    assert.equal(fresh.nextReadAt, null);
    assert.deepEqual(fresh.errors, []);
  });
}

test('a failed second call keeps fresh credit and the longest failure sets the account wait', async () => {
  const f = fixture('openrouter', ['credits', 'activity']);
  await f.read();
  f.pass(f.interval);
  f.reply((url) => url.endsWith('activity') ? new Response('', { status: 429 }) : Response.json({ amount: 5 }));
  const account = await f.read();
  assert.deepEqual(account.measures.map((m) => m.amount), [5, 1]);
  assert.equal(account.measures[1].asOf, iso(start));
  assert.equal(account.nextReadAt, iso(due + 5 * minute));
  f.pass(5 * minute - 1);
  await f.read();
  assert.equal(f.sent.length, 4);
  f.pass(1);
  f.reply((url) => new Response('', { status: url.endsWith('activity') ? 429 : 401 }));
  const rejected = await f.read();
  assert.equal(rejected.state, 'unauthorized');
  assert.equal(rejected.nextReadAt, iso(due + 15 * minute));
});

test('the second key rests for ten minutes without restarting its wait or stopping the first', async () => {
  const f = fixture('vercel-ai-gateway', ['credits', 'budgets']);
  const p = { ...profile, provider: 'vercel-ai-gateway', scope: 'team_A',
    credentials: { gateway: 'AI_GATEWAY_API_KEY', team: 'VERCEL_TOKEN' } };
  await f.read(p);
  f.pass(f.interval);
  f.reply((url) => url.includes('budgets') ? new Response('', { status: 401 }) : Response.json({ amount: 2 }));
  const failed = await f.read(p);
  assert.equal(failed.state, 'partial');
  assert.equal(failed.nextReadAt, null);
  assert.equal(failed.missing[0].reason, 'failed');
  assert.equal(failed.measures.length, 1);
  f.reply(() => Response.json({ amount: 3 }));
  f.pass(f.interval);
  const paused = await f.read(p);
  assert.equal(paused.measures[0].amount, 3);
  assert.equal(paused.state, 'partial');
  assert.equal(f.sent.length, 5);
  f.pass(f.interval);
  assert.equal((await f.read(p)).state, 'ok');
  assert.equal(f.sent.length, 7);
});

test('another variable and a replaced value get a new read immediately', async () => {
  const f = fixture();
  await f.read();
  f.pass(f.interval);
  f.reply(() => new Response('', { status: 401 }));
  const refused = await f.read();
  assert.equal(refused.measures[0].amount, 1);
  assert.equal(refused.nextReadAt, iso(due + 10 * minute));
  f.env.OTHER_OPENROUTER_KEY = f.env.OPENROUTER_KEY;
  const changed = { ...profile, credentials: { key: 'OTHER_OPENROUTER_KEY' } };
  assert.deepEqual((await f.read(changed)).measures, []);
  assert.equal(f.sent.length, 3);
  f.env.OTHER_OPENROUTER_KEY = 'test-other-token';
  f.reply(() => Response.json({ amount: 4 }));
  const result = await f.read(changed);
  assert.equal(result.measures[0].amount, 4);
  assert.equal(result.state, 'ok');
  assert.equal(result.observedAt, iso(due));
  assert.equal(result.nextReadAt, null);
  assert.deepEqual(result.errors, []);
  assert.equal(f.sent.length, 4);
});

test('unsetting a variable forgets the previous observation immediately', async () => {
  const f = fixture();
  await f.read();
  delete f.env.OPENROUTER_KEY;
  const empty = await f.read();
  assert.equal(empty.observedAt, null);
  assert.deepEqual(empty.measures, []);
  assert.equal(empty.errors[0].kind, 'missing_key');
  assert.equal(empty.nextReadAt, null);
  assert.equal(f.sent.length, 1);
});

for (const [provider, code] of [['codex-chatgpt', 'unauthorized'], ['amp', 'amp_signed_out'], ['claude-code', 'claude_unauthorized']]) {
  test(provider + ' retries a refused sign-in after one minute', async () => {
    let now = start;
    let calls = 0;
    const base = registry[provider];
    const run = async () => ++calls === 2 ? fail('key_rejected', code) : good(now);
    const adapter = { ...base, read: (p, ctx) => base.cacheKey(p, ctx) === null
      ? ctx.throttled('one@example.com', base.minIntervalMs, run, { shortRefusal: true }) : run() };
    const reader = createReader({ now: () => now, lookup: () => adapter });
    const read = () => reader.read({ id: 'a', label: '', provider });
    await read();
    now += base.minIntervalMs;
    const failed = await read();
    assert.equal(failed.observedAt, iso(start));
    assert.equal(failed.windows[0].usedPercent, 15);
    assert.equal(failed.state, 'unauthorized');
    assert.deepEqual(failed.errors, fail('key_rejected', code).errors);
    assert.equal(failed.nextReadAt, iso(now + minute));
    now += minute - 1;
    assert.deepEqual(await read(), failed);
    assert.equal(calls, 2);
    now++;
    const next = await read();
    assert.equal(next.nextReadAt, null);
    assert.deepEqual(next.errors, []);
    assert.equal(calls, 3);
  });
}

test('a replaced stored login cannot inherit windows or a wait', async () => {
  const adapter = { ...registry.pi, read: async (p, ctx) => ctx.login(p.id).identity === 'old' ? good(start) : fail('provider_down') };
  const reader = createReader({ lookup: () => adapter });
  const read = (identity) => reader.read({ id: 'p', label: '', provider: 'pi' }, { localCredentials: true, login: () => ({ identity }) });
  assert.equal((await read('old')).windows.length, 1);
  assert.deepEqual((await read('new')).windows, []);
});

test('local sign-ins off clears values and does not consult the stored login', async () => {
  let calls = 0;
  const adapter = { ...registry.pi, read: async (p, ctx) => ctx.localCredentials
    ? (++calls === 1 ? good(start) : fail('timeout')) : registry.pi.read(p, ctx) };
  const reader = createReader({ lookup: () => adapter });
  const read = (on) => reader.read({ id: 'p', provider: 'pi', label: '' },
    { localCredentials: on, login: () => { assert.ok(on); return { identity: 'old' }; } });
  await read(true);
  const off = await read(false);
  assert.deepEqual(off.windows, []);
  assert.equal(off.observedAt, null);
  assert.equal(off.nextReadAt, null);
  assert.equal(off.errors[0].code, 'local_sign_ins_off');
  assert.deepEqual((await read(true)).windows, []);
});

test('a stored login read before the switch went off is not sent, and its failure is not kept', async (t) => {
  let on = true;
  let sent = 0;
  t.mock.method(globalThis, 'fetch', async () => { sent++; return Response.json({}); });
  const reader = createReader();
  const read = () => reader.read({ id: 'p', provider: 'pi', label: '', login: 'claude' }, {
    localCredentials: on, canReadLocal: async () => on, login: () => ({ identity: 'same' }),
    entries: async () => { if (!sent) on = false; return [{ kind: 'claude', token: 'test-api-token', expires: null }]; },
  });
  assert.deepEqual((await read()).windows, []);
  assert.equal(sent, 0);
  on = true;
  sent = 1;
  await read();
  assert.equal(sent, 2);
});

async function claude(t) {
  const dir = await mkdtemp(join(tmpdir(), 'subset-usage-wait-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = registry['claude-code'];
  let calls = 0;
  const adapter = { ...base, read: (p, ctx) => base.read(p, { ...ctx,
    throttled: (key, ms, run, options) => ctx.throttled(key, ms, async () =>
      ++calls === 1 ? good(start) : fail('provider_down'), options),
  }) };
  const reader = createReader({ lookup: () => adapter });
  return (email) => reader.read({ id: 'a', label: '', provider: base.info.id, claudeConfigDir: dir, snapshotFile: join(dir, 'missing') }, {
    localCredentials: true, bindClaudeIdentity: async (_, snapshot) => snapshot,
    claudeAuth: () => ({ value: Promise.resolve({ email, loggedIn: !!email, authMethod: 'claude.ai' }), at: start }),
  });
}

test('another Claude email never sees previous live values', async (t) => {
  const read = await claude(t);
  assert.equal((await read('a@example.com')).windows.length, 1);
  const changed = await read('b@example.com');
  assert.equal(changed.email, 'b@example.com');
  assert.deepEqual(changed.windows, []);
});

test('Claude signed out loses values and forgets the live entry', async (t) => {
  const read = await claude(t);
  await read('a@example.com');
  const signedOut = await read(null);
  assert.equal(signedOut.observedAt, null);
  assert.equal(signedOut.nextReadAt, null);
  assert.equal(signedOut.errors[0].code, 'claude_signed_out');
  assert.deepEqual((await read('a@example.com')).windows, []);
});

test('fallback reads another tool over old values except when rate limited or blocked', async () => {
  let calls = 0;
  const other = async () => { calls++; return good(start + minute, 40); };
  const owner = { ...good(start), source: 'Direct', state: 'partial', errors: fail('provider_down').errors, nextReadAt: iso(start + minute) };
  const chosen = await withFallback(owner, other, 'Pi');
  assert.equal(chosen.windows[0].usedPercent, 40);
  assert.equal(chosen.errors[0].kind, 'provider_down');
  assert.equal((await withFallback({ ...owner, errors: fail('rate_limited').errors }, other, 'Pi')).windows[0].usedPercent, 15);
  await withFallback({ ...owner, state: 'blocked' }, other, 'Pi');
  assert.equal(calls, 1);
});

test('identity matches stay within a provider, and only history gets reported days', () => {
  const days = [{ measureId: 'spend', date: '2026-12-01', amount: 1, currency: 'USD', basis: 'reported', timeZone: 'UTC' }];
  const input = ['openrouter', 'openrouter', 'manus'].map((provider, i) => ({
    ...good(start), provider, id: String(i), identity: 'private', workspaceId: 'private', spendDays: days,
    parts: [], failures: [], rejectedSlots: [], retryAfterMs: 123,
  }));
  const history = {};
  const result = publicAccounts(input, history);
  assert.deepEqual(result.map((account) => account.sameAs), [undefined, '0', undefined]);
  assert.deepEqual(history['0'], days);
  assert.doesNotMatch(JSON.stringify(result), /private|spendDays|workspaceId|identity|retryAfterMs|parts|failures|rejectedSlots/);
});

test('a deadline returns the old observation with a timeout, then keeps the late good read', { timeout: 3000 }, async () => {
  let now = start;
  let calls = 0;
  const pending = Promise.withResolvers();
  const adapter = { ...registry.amp, read: async () => ++calls === 1 ? good(now) : pending.promise };
  const reader = createReader({ now: () => now, deadlineMs: 15, lookup: () => adapter });
  const read = () => reader.read({ provider: 'amp', id: 'a', label: '' });
  await read();
  now += minute;
  const late = await read();
  assert.equal(late.errors[0].kind, 'timeout');
  assert.equal(late.state, 'partial');
  assert.equal(late.observedAt, iso(start));
  assert.equal(late.windows[0].usedPercent, 15);
  assert.equal(late.nextReadAt, iso(now + minute));
  now += minute - 1;
  assert.deepEqual(await read(), late);
  assert.equal(calls, 2);
  pending.resolve(good(now, 99));
  await tick();
  const next = await read();
  assert.equal(next.windows[0].usedPercent, 99);
  assert.equal(next.nextReadAt, null);
  assert.deepEqual(next.errors, []);
});

test('four present and network reads together, queued accounts start their own deadline', { timeout: 3000 }, async () => {
  const gate = Promise.withResolvers();
  let running = 0;
  let peak = 0;
  const wait = async () => {
    peak = Math.max(peak, ++running);
    await gate.promise;
    await tick();
    running--;
  };
  const adapters = {
    amp: { ...registry.amp, read: async () => { await wait(); return good(start); } },
    openrouter: { ...registry.openrouter, read: async (_, ctx) => ({ parts: await Promise.all(
      ['credits', 'activity'].map(async (id) => part(id, await ctx.request(id)))) }) },
  };
  const reader = createReader({ deadlineMs: 60, lookup: (id) => adapters[id], env: { OPENROUTER_KEY: 'test-api-token' },
    fetch: async () => { await wait(); return Response.json({ amount: 3 }); } });
  const all = Array.from({ length: 8 }, (_, i) => reader.read({ ...profile, provider: i % 2 ? 'amp' : 'openrouter', id: String(i) }));
  const first = await Promise.all(all.slice(0, 4));
  assert.ok(first.every((a) => a.errors[0]?.kind === 'timeout'));
  assert.equal(running, 4);
  gate.resolve();
  for (const a of await Promise.all(all.slice(4))) assert.equal(a.state, 'ok');
  assert.equal(peak, 4);
});

test('a consent answer that arrives late never turns a switched-off Cursor read on again', { timeout: 5000 }, async () => {
  const uses = ['GetCreditGrantsBalance', 'GetPlanInfo', 'cursorAuth/stripeMembershipType', 'cursorAuth/cachedEmail'];
  // `first` is the parallel check that sees the switch off. The others read the setting just before that and answer later.
  const read = async (first) => {
    const used = [];
    const waiting = [];
    let parallel = false;
    let on = true;
    const adapter = { ...registry['cursor-local'], read: (p) => readCursorLocalProfile(p, {
      readSecret: async () => 'test-api-token',
      readState: async (key) => { used.push(key); return null; },
      fetch: async (url) => {
        used.push(String(url).split('/').at(-1));
        parallel = true;
        return Response.json({ planUsage: { totalPercentUsed: 25 } });
      },
    }) };
    const pending = createReader({ lookup: () => adapter }).read({ id: 'a', label: '', provider: 'cursor-local' }, {
      localCredentials: true,
      canReadLocal: async (p) => {
        if (!p || !parallel || waiting.length === uses.length) return on;
        const answer = Promise.withResolvers();
        waiting.push(answer);
        return answer.promise;
      },
    });
    while (waiting.length < uses.length) await tick();
    if (first !== undefined) {
      on = false;
      waiting[first].resolve(false);
      await tick();
    }
    for (const answer of waiting) answer.resolve(true);
    await pending;
    return used.sort();
  };
  assert.deepEqual(await read(), ['GetCurrentPeriodUsage', ...uses].sort());
  for (const first of uses.keys()) assert.deepEqual(await read(first), ['GetCurrentPeriodUsage'], uses[first]);
});
