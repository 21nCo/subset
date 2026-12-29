import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus } from '../dist/index.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry['vercel-ai-gateway'];
const scope = 'team_A';
const credentials = { gateway: 'AI_GATEWAY_API_KEY', team: 'VERCEL_TOKEN' };
const env = { AI_GATEWAY_API_KEY: 'test-gateway-key', VERCEL_TOKEN: 'test-team-token' };
const now = Date.parse('2026-12-05T12:00:00Z');
const pass = { remaining: '4.50', resets_at: '2027-01-01T08:00:00Z',
  window: { used: 12, limit: 48, resets_at: '2026-12-05T13:00:00Z' } };
const credits = { balance: '-1.25', total_used: '12345', token_pass: pass };
const team = { quotaEntityId: 'team_A', scopeId: 'team_A', active: true, scopeType: 'team', name: 'All\nprojects',
  refreshPeriod: 'monthly', limitAmount: 80, currentSpend: 50 };
const project = { ...team, quotaEntityId: 'prj_A', scopeId: 'prj_A', name: 'a'.repeat(100), scopeType: 'project',
  refreshPeriod: 'daily', currentSpend: 80 };
const answer = (json) => ({ ok: true, json });

async function read(rows, credit = credits, options = {}) {
  const account = await readProvider(adapter, { credits: answer(credit),
    ...(rows === undefined ? {} : { budgets: answer({ budgets: rows }) }) }, { now, credentials, scope, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
}

function prepare(fetch, variables = env, profile = {}) {
  const account = adapter.parseAccount({ id: 'test-account', provider: adapter.info.id, label: 'Work',
    credentials, scope, ...profile });
  assert.ok(account);
  const { context, fingerprint } = prepareRequests(adapter, account, { env: variables, fetch, now: () => now });
  return { fingerprint, account, read: async (previous) =>
    buildAccount(adapter, account, await adapter.read(account, context), now, previous) };
}

test('gateway reports signed credit, a five-hour quota, pass renewal and active budgets without lifetime spend', async () => {
  const account = await read([project, team, { ...team, active: false }, { ...team, archived: true },
    { ...team, archivedAt: '2026-12-01T00:00:00Z' }]);
  assert.equal(account.state, 'ok');
  assert.deepEqual(account.errors, []);
  assert.deepEqual(account.missing, []);
  assert.deepEqual(account.measures, [
    { id: 'balance', type: 'credit', label: 'Credit balance', amount: -1.25, expiresAt: null, unit: 'USD', basis: 'provider-reported' },
    { id: 'token_pass', type: 'entitlement', label: 'Token pass', included: null, remaining: 4.5,
      renewsAt: pass.resets_at, unit: 'USD', basis: 'provider-reported' },
    { id: 'budget:id:team_A', type: 'budget', label: 'Allprojects', limit: 80, used: 50, remaining: null, period: 'month',
      resetsAt: null, covers: 'team', atLimit: 'stops', unit: 'USD', basis: 'provider-reported' },
    { id: 'budget:id:prj_A', type: 'budget', label: 'a'.repeat(80), limit: 80, used: 80, remaining: null, period: 'day',
      resetsAt: null, covers: 'project', atLimit: 'stops', unit: 'USD', basis: 'provider-reported' },
  ]);
  assert.deepEqual(account.windows, [{ limitId: 'token_pass', label: 'Token pass', durationMinutes: 300,
    usedPercent: 25, remainingPercent: 75, usedKind: 'calculated-estimate', remainingKind: 'calculated-estimate',
    kind: 'provider-reported-quota', resetsAt: pass.window.resets_at }]);
});

test('a larger pass keeps its entitlement without a window, and no pass leaves only credit', async () => {
  const larger = await read([], { ...credits, token_pass: { ...pass, window: null } });
  assert.equal(larger.state, 'ok');
  assert.deepEqual(larger.windows, []);
  assert.equal(larger.measures[1].remaining, 4.5);
  assert.equal(larger.measures[1].renewsAt, pass.resets_at);
  assert.deepEqual(larger.missing, [{ measure: 'quota', reason: 'not_offered' }, { measure: 'budget', reason: 'none_set' }]);
  const none = await read([], { balance: '0' });
  assert.equal(none.state, 'ok');
  assert.deepEqual(none.windows, []);
  assert.deepEqual(none.measures.map((m) => m.type), ['credit']);
  assert.deepEqual(none.missing.slice(0, 2), ['entitlement', 'quota'].map((measure) => ({ measure, reason: 'plan_required' })));
});

test('missing pass amounts, windows or malformed credit leave the other measures intact', async () => {
  for (const [change, missing] of [[{ remaining: undefined }, 'entitlement'], [{ window: undefined }, 'quota'],
    [{ window: { ...pass.window, limit: 0 } }, 'quota']]) {
    const account = await read([team], { ...credits, token_pass: { ...pass, ...change } });
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.missing, [{ measure: missing, reason: 'unknown' }]);
    assert.deepEqual(account.measures.map((m) => m.type), missing === 'quota' ? ['credit', 'entitlement', 'budget'] : ['credit', 'budget']);
    assert.equal(account.windows.length, missing === 'quota' ? 0 : 1);
  }
  const account = await read([team, { ...project, currentSpend: null }], { ...credits, balance: ' ' });
  assert.deepEqual(account.missing, ['credit', 'budget'].map((measure) => ({ measure, reason: 'unknown' })));
  assert.deepEqual(account.measures.map((m) => m.type), ['entitlement', 'budget']);
  assert.equal(account.windows.length, 1);
});

test('budgets need a second key and a team ID, otherwise only credits are requested', async () => {
  for (const [options, reason] of [[{ credentials: { gateway: credentials.gateway } }, 'needs_second_key'],
    [{ scope: undefined }, 'needs_scope']]) {
    const account = await read(undefined, credits, options);
    assert.equal(account.state, 'ok');
    assert.deepEqual(account.missing, [{ measure: 'budget', reason }]);
    assert.equal(account.measures.length, 2);
  }
});

test('only a reached active team budget blocks, preserving all the figures', async () => {
  for (const currentSpend of [80, 81]) {
    const account = await read([project, { ...team, currentSpend }]);
    assert.equal(account.state, 'blocked');
    assert.equal(account.measures.length, 4);
    assert.equal(account.windows.length, 1);
  }
  for (const change of [{ scopeType: 'project' }, { scopeType: 'key' }, { scopeType: 'user' },
    { scopeType: 'app' }, { active: false }, { archived: true }]) {
    const account = await read([{ ...team, currentSpend: 80, ...change }]);
    assert.equal(account.state, 'ok');
  }
});

test('31 active budgets keep the team first and count all three measures beyond 30', async () => {
  const projects = Array.from({ length: 30 }, (_, i) => ({ ...project, quotaEntityId: 'prj_' + i, scopeId: 'prj_' + i }));
  const account = await read([...projects, { ...team, currentSpend: 80 }]);
  assert.equal(account.state, 'blocked');
  assert.equal(account.measures.length, 30);
  assert.equal(account.measuresLeftOut, 3);
  assert.equal(account.measures[2].covers, 'team');
  assert.deepEqual((await read([{ ...team, currentSpend: 80 }, ...projects.reverse()])).measures, account.measures);
});

test('gateway and team keys reach only their declared GET addresses with a five-minute interval', async () => {
  const sent = [];
  const { read, account } = prepare(async (url, init) => {
    sent.push([url, init.method, init.headers]);
    return Response.json(url.endsWith('credits') ? credits : { budgets: [team] });
  });
  assert.equal(adapter.minIntervalMs, 300_000);
  assert.equal((await read()).state, 'ok');
  assert.deepEqual(sent, [
    ['https://ai-gateway.vercel.sh/v1/credits', 'GET', { Authorization: 'Bearer test-gateway-key' }],
    ['https://api.vercel.com/ai-gateway/budgets/list?teamId=team_A&includeDefaultCovered=false', 'GET', { Authorization: 'Bearer test-team-token' }],
  ]);
  assert.equal(adapter.parseAccount({ ...account, credentials: { gateway: 'VERCEL_TOKEN' } }), null);
  assert.equal(adapter.parseAccount({ ...account, credentials: { ...credentials, team: 'AI_GATEWAY_API_KEY' } }), null);
});

test('a variable containing both slot names cannot send one key to both hosts', async () => {
  const name = 'VERCEL_AI_GATEWAY_KEY';
  const account = await readProvider(adapter, {}, { scope, credentials: { gateway: name, team: name } });
  assert.equal(account.state, 'unauthorized');
  assert.equal(account.errors[0].kind, 'key_rejected');
  assert.match(account.errors[0].message, /separate variables/);
});

test('two gateway variables give separate account sources, cache fingerprints and balances', async () => {
  const variables = { ...env, WORK_AI_GATEWAY_KEY: 'test-work-key' };
  const reply = async (_, init) => Response.json({ balance: init.headers.Authorization === 'Bearer test-work-key' ? '2' : '1' });
  const [a, b] = ['AI_GATEWAY_API_KEY', 'WORK_AI_GATEWAY_KEY'].map((gateway, i) =>
    prepare(reply, variables, { credentials: { gateway }, id: 'account' + i }));
  assert.notEqual(adapter.sourceKey(a.account), adapter.sourceKey(b.account));
  assert.notEqual(a.fingerprint, b.fingerprint);
  assert.deepEqual((await Promise.all([a.read(), b.read()])).map((r) => [r.id, r.measures[0].amount]),
    [['account0', 1], ['account1', 2]]);
});

test('team API 403 drops old budgets alone and 401 reports the team ID, keeping the token pass', async () => {
  const previous = await read([team]);
  for (const [status, kind, message] of [
    [403, 'key_rejected', 'Vercel refused this token: it is wrong, expired or not allowed to read this'],
    [401, 'wrong_scope', 'the team ID is missing or was not accepted'],
  ]) {
    const account = await prepare(async (url) => url.endsWith('credits') ? Response.json(credits)
      : new Response('private error', { status })).read(status === 403 ? previous : undefined);
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.errors.map((e) => e.kind), [kind]);
    assert.ok(account.errors[0].message.startsWith(message));
    if (status === 403) assert.match(account.errors[0].message, /and restart Subset/);
    assert.deepEqual(account.rejectedSlots, status === 403 ? ['team'] : []);
    assert.deepEqual(account.measures, previous.measures.slice(0, 2));
    assert.deepEqual(account.windows, previous.windows);
    assert.deepEqual(account.missing, [{ measure: 'budget', reason: 'failed' }]);
  }
});

test('gateway 401 and 403 use general errors, and a missing variable sends nothing', async () => {
  for (const [status, kind] of [[401, 'key_rejected'], [403, 'no_permission'], [null, 'missing_key']]) {
    let sent = 0;
    const account = await prepare(async () => { sent++; return new Response('', { status }); },
      status ? env : {}, { credentials: { gateway: credentials.gateway } }).read();
    assert.equal(sent, status ? 1 : 0);
    assert.equal(account.state, 'unauthorized');
    assert.equal(account.errors[0].kind, kind);
  }
});

test('gateway rate limits, team reset seconds, server failure, timeout and unreadable answers keep their kinds', async () => {
  for (const [status, headers, kind, wait] of [
    [429, {}, 'rate_limited', null], [429, { 'Retry-After': '42' }, 'rate_limited', 42000],
    [502, {}, 'provider_down', null], [200, {}, 'bad_answer', null],
  ]) {
    const account = await prepare(async () => new Response('invalid', { status, headers }),
      env, { credentials: { gateway: credentials.gateway } }).read();
    assert.deepEqual(account.failures.map((f) => [f.kind, f.retryAfterMs]), [[kind, wait]]);
  }
  const limited = await prepare(async (url) => url.endsWith('credits') ? Response.json(credits)
    : new Response('', { status: 429, headers: { 'X-RateLimit-Reset': String(now / 1000 + 90) } })).read();
  assert.deepEqual(limited.failures.map((f) => [f.kind, f.retryAfterMs]), [['rate_limited', 90000]]);
  const timed = await readProvider(adapter, { credits: { ok: false, kind: 'timeout', code: null, status: null, retryAfterMs: null } });
  assert.equal(timed.errors[0].kind, 'timeout');
});

test('gateway results, errors and logs never expose either key or a provider error sentence', async (t) => {
  const logs = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => logs.push(args));
  for (const value of Object.values(env)) {
    const account = await prepare(async (url) => url.endsWith('credits') ? new Response('private error ' + value, { status: 403 })
      : Response.json({ budgets: [{ ...team, name: value }] })).read();
    assert.doesNotMatch(JSON.stringify(account), /test-gateway-key|test-team-token|private error/);
    assert.deepEqual(account.errors.map((e) => e.kind), ['no_permission', 'bad_answer']);
  }
  assert.deepEqual(logs, []);
});

test('an idle Token Pass window reports 100% remaining without a reset time', async () => {
  const account = await read([team], { ...credits, token_pass: { ...pass,
    window: { ...pass.window, used: '0', resets_at: null } } });
  assert.equal(account.state, 'ok');
  assert.equal(account.windows[0].remainingPercent, 100);
  assert.equal(account.windows[0].resetsAt, null);
});
