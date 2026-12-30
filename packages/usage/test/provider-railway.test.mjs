import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageStatus, isUsageStatus, usageText } from '../dist/index.js';
import { buildAccount } from '../dist/providers/account.js';
import { registry } from '../dist/providers/registry.js';
import { prepareRequests } from '../dist/providers/request.js';
import { readProvider } from './provider-reader.mjs';

const adapter = registry.railway;
const now = Date.parse('2026-12-05T12:00:00Z');
const scope = 'test-workspace';
const variable = 'RAILWAY_WORKSPACE_TOKEN';
const token = 'test-api-token';
const answer = (data) => ({ ok: true, json: { data } });
const plan = answer({ workspace: { plan: 'PRO' } });
const fields = {
  creditBalance: 871.42, remainingUsageCreditBalance: 872.43, currentUsage: 873.44,
  billingPeriod: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' },
  isTrialing: true, trialDaysRemaining: 17,
  usageLimit: { softLimit: 874.45, hardLimit: 875.46, isOverLimit: false },
};
const customer = (changes = {}) => answer({ workspace: { customer: { ...fields, ...changes } } });
const agent = answer({ agentUsage: { totalUsedCents: 87643, hardLimitCents: 87643 } });
const complete = { plan, customer: customer(), agent };
const unknown = ['credit', 'spend', 'budget', 'budget'].map((measure) => ({ measure, reason: 'unknown' }));

const read = async (answers = {}, options = {}) => {
  const account = await readProvider(adapter, { ...complete, ...answers }, { scope, now, ...options });
  assert.ok(isUsageStatus(createUsageStatus([account])));
  return account;
};

function requestRead(fetch, { id = 'test-account', credential = variable, workspace = scope, env = { [variable]: token } } = {}) {
  const profile = { id, label: id, provider: 'railway', credentials: { workspace: credential }, scope: workspace };
  const { context, fingerprint } = prepareRequests(adapter, profile, { env, fetch, now: () => now });
  const read = async () => buildAccount(adapter, profile, await adapter.read(profile, context), now);
  return { context, fingerprint, read };
}

test('Railway keeps the plan and suppresses every money amount until the units are known', async () => {
  const account = await read();
  const status = createUsageStatus([account], new Date(now));
  assert.equal(account.plan, 'PRO');
  assert.equal(account.state, 'partial');
  assert.deepEqual(account.measures, []);
  assert.deepEqual(account.missing, unknown);
  assert.deepEqual(account.errors, []);
  for (const output of [JSON.stringify(account), JSON.stringify(status), usageText(status, new Date(now))]) {
    assert.doesNotMatch(output, /87[1-5]\.4[2-6]|87643|\b17\b|trialDaysRemaining|2027-01-01/);
  }
});

test('Railway sanitizes plan labels and a missing optional field leaves the plan and other gaps', async () => {
  const account = await read({ plan: answer({ workspace: { plan: 'PRO\n_' + 'A'.repeat(100) } }),
    customer: customer({ usageLimit: null }), agent: answer({ agentUsage: { totalUsedCents: 87643 } }) });
  assert.equal(account.state, 'partial');
  assert.equal(account.plan, 'PRO_' + 'A'.repeat(76));
  assert.deepEqual(account.missing, unknown);
  assert.deepEqual(account.errors, []);
});

test('Railway blocks only on an exceeded customer limit with a hard limit set, including zero', async () => {
  for (const hardLimit of [875.46, 0]) {
    const account = await read({ customer: customer({ usageLimit: { isOverLimit: true, hardLimit } }) });
    assert.equal(account.state, 'blocked');
    assert.deepEqual(account.measures, []);
    assert.deepEqual(account.missing, unknown);
    assert.equal(account.plan, 'PRO');
  }
  for (const usageLimit of [{ isOverLimit: true, softLimit: 874.45 }, { isOverLimit: true, hardLimit: null },
    { isOverLimit: true, hardLimit: '875.46' }, { isOverLimit: false, hardLimit: 875.46 }, null]) {
    const account = await read({ customer: customer({ usageLimit }) });
    assert.equal(account.state, 'partial');
    assert.deepEqual(account.missing, unknown);
    assert.equal(account.parts.find(({ callId }) => callId === 'agent').blocked, undefined);
  }
});

test('Railway customer denial preserves the plan and drops the earlier blocked state', async () => {
  const previous = await read({ customer: customer({ usageLimit: { isOverLimit: true, hardLimit: 875.46 } }) });
  assert.equal(previous.state, 'blocked');
  const account = await read({ customer: { ok: true, json: {
    data: customer({ usageLimit: { isOverLimit: true, hardLimit: 875.46 } }).json.data,
    errors: [{ extensions: { code: 'FORBIDDEN' }, path: ['workspace', 'customer'], message: 'provider details' }],
  } } }, { previous });
  assert.equal(account.state, 'partial');
  assert.equal(account.plan, 'PRO');
  assert.deepEqual(account.measures, []);
  assert.deepEqual(account.missing, [...['credit', 'spend', 'budget'].map((measure) => ({ measure, reason: 'failed' })),
    { measure: 'budget', reason: 'unknown' }]);
  assert.equal(account.errors[0].kind, 'no_permission');
  assert.doesNotMatch(JSON.stringify(account), /provider details|875\.46/);
});

test('Railway maps HTTP 200 GraphQL token, field, workspace and other errors to their own kinds', async () => {
  for (const [error, kind] of [
    [{ extensions: { code: 'UNAUTHENTICATED' }, message: 'provider details' }, 'key_rejected'],
    [{ message: 'Not Authorized' }, 'key_rejected'],
    [{ extensions: { code: 'FORBIDDEN' }, path: ['workspace', 'customer'], message: 'provider details' }, 'no_permission'],
    [{ message: 'Not Authorized', path: ['workspace', 'customer'] }, 'no_permission'],
    [{ extensions: { code: 'NOT_FOUND' }, path: ['workspace'], message: 'provider details' }, 'wrong_scope'],
    [{ extensions: { code: 'WORKSPACE_NOT_FOUND' }, message: 'provider details' }, 'wrong_scope'],
    [{ message: 'Workspace not found: workspace details' }, 'wrong_scope'],
    [{ message: 'some other provider details' }, 'bad_answer'],
    [null, 'bad_answer'],
  ]) {
    const remote = requestRead(async (_url, { body }) => Response.json(JSON.parse(body).query.startsWith('query Customer')
      ? { errors: [error] } : (JSON.parse(body).query.startsWith('query Plan') ? plan.json : agent.json)));
    const account = await remote.read();
    assert.deepEqual(account.errors.map((item) => item.kind), [kind]);
    assert.equal(account.state, kind === 'key_rejected' ? 'unauthorized' : 'partial');
    assert.equal(account.plan, 'PRO');
    assert.doesNotMatch(JSON.stringify(account), /provider details|workspace details|Not Authorized/);
  }
});

test('Railway sends exactly three fixed read queries with the workspace ID as a variable', async () => {
  const queries = [
    'query Plan($workspaceId: String!) { workspace(workspaceId: $workspaceId) { plan } }',
    'query Customer($workspaceId: String!) { workspace(workspaceId: $workspaceId) { customer { creditBalance remainingUsageCreditBalance currentUsage billingPeriod { start end } isTrialing trialDaysRemaining usageLimit { softLimit hardLimit isOverLimit } } } }',
    'query Agent($workspaceId: String!) { agentUsage(workspaceId: $workspaceId) { hardLimitCents totalUsedCents } }',
  ];
  const sent = [];
  const { context, read } = requestRead(async (url, init) => {
    const replies = [plan.json, complete.customer.json, agent.json];
    const response = Response.json(replies[sent.length]);
    sent.push({ url, ...init });
    return response;
  });
  const mutation = 'mutation { changeWorkspace }';
  assert.equal((await context.request('plan', { body: mutation })).kind, 'bad_answer');
  assert.equal((await context.request('plan', { query: { query: mutation } })).kind, 'bad_answer');
  assert.equal(sent.length, 0);
  assert.equal((await read()).plan, 'PRO');
  assert.equal(adapter.minIntervalMs, 15 * 60_000);
  assert.deepEqual(sent.map(({ url, method, headers, body }) => {
    const request = JSON.parse(body);
    assert.doesNotMatch(request.query, /\bmutation\b|test-workspace/i);
    return [url, method, headers, { ...request, query: request.query.replace(/\s+/g, ' ') }];
  }), queries.map((query) => ['https://backboard.railway.com/graphql/v2', 'POST',
    { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, { query, variables: { workspaceId: scope } }]));
});

test('Railway workspace variables and scopes produce separate accounts and cache fingerprints', async () => {
  const otherVariable = 'RAILWAY_OTHER_TOKEN';
  const otherToken = 'test-other-token';
  const env = { [variable]: token, [otherVariable]: otherToken };
  const fetch = async (_url, { headers, body }) => {
    const first = headers.Authorization === `Bearer ${token}`;
    assert.equal(headers.Authorization, `Bearer ${first ? token : otherToken}`);
    assert.ok([scope, 'other-workspace'].includes(JSON.parse(body).variables.workspaceId));
    return Response.json({ data: { workspace: { plan: first ? 'PRO' : 'HOBBY', customer: fields }, agentUsage: {} } });
  };
  const first = requestRead(fetch, { id: 'first', env });
  const second = requestRead(fetch, { id: 'second', credential: otherVariable, workspace: 'other-workspace', env });
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.notEqual(first.fingerprint, requestRead(fetch, { id: 'first', credential: otherVariable, env }).fingerprint);
  assert.notEqual(first.fingerprint, requestRead(fetch, { id: 'first', workspace: 'other-workspace', env }).fingerprint);
  assert.deepEqual((await Promise.all([first.read(), second.read()])).map(({ id, plan }) => [id, plan]),
    [['first', 'PRO'], ['second', 'HOBBY']]);
});

test('Railway surfaces transport errors through the shared request path and redacts the key', async (t) => {
  const logs = [];
  for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, (...args) => logs.push(args));
  const absent = await requestRead(async () => assert.fail('missing token sent a request'), { env: {} }).read();
  assert.equal(absent.state, 'unauthorized');
  assert.deepEqual(absent.errors.map(({ kind }) => kind), ['missing_key', 'missing_key', 'missing_key']);
  for (const [status, headers, kind, delay] of [
    [401, {}, 'key_rejected', null], [403, {}, 'no_permission', null],
    [429, { 'Retry-After': '120' }, 'rate_limited', 120_000], [429, {}, 'rate_limited', null],
    [503, {}, 'provider_down', null], [200, {}, 'bad_answer', null],
  ]) {
    const account = await requestRead(async () => Response.json({ errors: 'invalid body', data: [] }, { status, headers })).read();
    assert.deepEqual(account.errors.map((item) => item.kind), [kind, kind, kind]);
    assert.deepEqual(account.failures.map((item) => item.retryAfterMs), [delay, delay, delay]);
  }
  const failure = await requestRead(async (_url, { body }) => {
    if (JSON.parse(body).query.startsWith('query Plan')) return Response.json({ data: { workspace: { plan: token } } });
    throw Error(token);
  }).read();
  assert.deepEqual(failure.errors.map(({ kind }) => kind), ['bad_answer', 'provider_down', 'provider_down']);
  const status = createUsageStatus([failure]);
  assert.doesNotMatch(JSON.stringify(failure), /test-api-token/);
  assert.doesNotMatch(usageText(status), /test-api-token/);
  assert.deepEqual(logs, []);
});

test('Railway keeps the plan when the shared transport times out reading the customer', { timeout: 2_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let customerSent;
  const started = new Promise((resolve) => { customerSent = resolve; });
  const pending = requestRead(async (_url, { body, signal }) => {
    const { query } = JSON.parse(body);
    if (query.startsWith('query Customer')) {
      customerSent(signal);
      return new Promise(() => {});
    }
    return Response.json(query.startsWith('query Plan') ? plan.json : agent.json);
  }).read();
  const signal = await started;
  t.mock.timers.tick(15_000);
  const account = await pending;
  assert.equal(signal.aborted, true);
  assert.deepEqual(account.errors.map(({ kind }) => kind), ['timeout']);
  assert.equal(account.plan, 'PRO');
  assert.equal(account.state, 'partial');
});
