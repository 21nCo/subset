import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registry } from '../dist/providers/registry.js';
import { errorKind, prepareRequests, validScope } from '../dist/providers/request.js';

function fixture(adapter = registry.openrouter, values = {}, reply = () => new Response('{}')) {
  const { id, credentials } = adapter.info;
  const profile = { id: 'example', label: '', provider: id,
    credentials: Object.fromEntries(credentials.map((c) => [c.slot, c.suggestedEnv])), ...values };
  const env = Object.fromEntries(credentials.map((c) => [c.suggestedEnv, 'test-api-token-' + c.slot]));
  const sent = [];
  const fetch = async (url, init) => { sent.push({ url, ...init }); return reply(); };
  const prepare = () => prepareRequests(adapter, profile, { env, fetch });
  return { prepare, env, sent, profile };
}

test('undeclared calls and overrides of the address, method, query, headers or text fail before sending', async () => {
  const adapter = { ...registry.railway, calls: structuredClone(registry.railway.calls) };
  const { prepare, sent } = fixture(adapter, { scope: 'test-workspace' });
  const { context } = prepare();
  for (const id of ['mutation', '__proto__', 'https://example.invalid/', 'redeem']) assert.equal((await context.request(id)).ok, false);
  for (const override of [{ method: 'GET' }, { url: 'https://example.invalid/' }, { headers: { extra: 'value' } },
    { body: '{}' }, { query: 'other' }, { query: { operation: 'other' } }, { keySlot: 'team' },
    { onLine() {} }, { scope: 'other' }, Object.create({ method: 'GET' })]) {
    assert.equal((await context.request('plan', override)).kind, 'bad_answer');
  }
  assert.equal(sent.length, 0);
  adapter.calls[0].url = 'https://example.invalid/';
  assert.ok((await context.request('plan')).ok);
  assert.equal(sent[0].url, 'https://backboard.railway.com/graphql/v2');
  assert.equal(sent[0].method, 'POST');
  assert.equal(sent[0].body, registry.railway.calls[0].body.replace('{scope}', 'test-workspace'));
  for (const call of registry.railway.calls) assert.doesNotMatch(JSON.parse(call.body).query, /mutation/i);
});

test('only the declared slot goes to each address, with fixed and open query fields kept apart', async () => {
  const { prepare, sent } = fixture(registry['vercel-ai-gateway'], { scope: 'team_A' });
  const { context } = prepare();
  assert.equal(context.hasKey('gateway'), true);
  assert.equal(context.hasKey('other'), false);
  assert.equal((await context.request('budgets', { query: { teamId: 'other' } })).ok, false);
  for (const call of ['credits', 'budgets']) assert.ok((await context.request(call)).ok);
  assert.deepEqual(sent.map(({ method, url, headers }) => [method, url, headers]), [
    ['GET', 'https://ai-gateway.vercel.sh/v1/credits', { Authorization: 'Bearer test-api-token-gateway' }],
    ['GET', 'https://api.vercel.com/ai-gateway/budgets/list?teamId=team_A&includeDefaultCovered=false', { Authorization: 'Bearer test-api-token-team' }],
  ]);
  for (const init of sent) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.body, undefined);
  }
  const charges = fixture(registry.vercel, { scope: 'team_A' });
  await charges.prepare().context.request('charges', { query: { from: 'a&teamId=other', to: 'b' }, onLine() {} });
  assert.deepEqual(new URL(charges.sent[0].url).searchParams.getAll('teamId'), ['team_A']);
});

test('a malformed scope is refused for every provider even with an unrestricted pattern', async () => {
  for (const adapter of Object.values(registry)) {
    for (const scope of ['', '.', '..', 'a/b', 'a\\b', 'x?', '#', 'x\n', '\x00', '\x7f', '\u0085']) {
      assert.equal(validScope({ ...adapter.info, scopeField: { pattern: '.*' } }, scope), false);
      if (adapter.kind !== 'key') continue;
      const { prepare, sent, profile } = fixture(adapter, { scope });
      assert.equal(adapter.parseAccount(profile), null);
      const call = adapter.calls[0];
      const answer = await prepare().context.request(call.id, call.format === 'lines' ? { onLine() {} } : {});
      assert.equal(answer.kind, 'wrong_scope');
      assert.equal(sent.length, 0);
    }
  }
});

test('unset required or optional scopes and a missing second key make no call, boat defaults to personal', async () => {
  for (const [adapter, call] of [[registry.openrouter, 'budgets'], [registry.xai, 'balance']]) {
    const { prepare, sent } = fixture(adapter);
    assert.equal((await prepare().context.request(call)).kind, 'wrong_scope');
    assert.equal(sent.length, 0);
  }
  const gateway = fixture(registry['vercel-ai-gateway'], { scope: 'team_A' });
  delete gateway.env.VERCEL_TOKEN;
  assert.equal((await gateway.prepare().context.request('budgets')).kind, 'missing_key');
  assert.equal(gateway.sent.length, 0);
  const boat = fixture(registry.boat);
  assert.ok((await boat.prepare().context.request('limits')).ok);
  assert.equal(boat.sent[0].url, 'https://boat.dev/api/v1/limits?org=personal');
});

test('internal spaces, controls and non-ASCII keys never reach the network, logs or errors', async (t) => {
  const logs = [];
  for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, (...args) => logs.push(args));
  const { prepare, sent, env } = fixture(registry.gamma);
  for (const bad of ['\nx', ' x', '\t', 'é', '\x7f']) {
    env.GAMMA_API_KEY = 'test-api-token' + bad;
    const answer = await prepare().context.request('me');
    assert.equal(answer.kind, 'key_rejected');
    assert.doesNotMatch(JSON.stringify(answer), /test-api|token/);
  }
  assert.equal(sent.length, 0);
  env.GAMMA_API_KEY = '  test-api-token\r\n';
  assert.ok((await prepare().context.request('me')).ok);
  assert.deepEqual(sent[0].headers, { 'X-API-KEY': 'test-api-token' });
  for (const reply of [() => { throw Error('test-api-token-key'); },
    () => new Response('{"name":"test-api-token-key"}'), () => new Response('{"name":"test-api-token-\\u006bey"}')]) {
    const answer = await fixture(registry.openrouter, {}, reply).prepare().context.request('credits');
    assert.equal(answer.ok, false);
    assert.doesNotMatch(JSON.stringify(answer), /test-api|token/);
  }
  assert.deepEqual(logs, []);
});

test('a malformed or oversized answer never supplies a partial sum', async () => {
  const adapter = { ...registry.vercel, calls: [{ ...registry.vercel.calls[0], maxBytes: 20 }] };
  for (const body of ['{}\nbad', '{}\nnull', '{}\n[]', '{}\n' + ' '.repeat(20), new Uint8Array([255])]) {
    const rows = [];
    const { context } = fixture(adapter, { scope: 'team_A' }, () => new Response(body)).prepare();
    assert.equal((await context.request('charges', { onLine: (row) => rows.push(row) })).kind, 'bad_answer');
    assert.deepEqual(rows, []);
  }
  const { context } = fixture(adapter, { scope: 'team_A' }, () => new Response('{}\r\n{}\n')).prepare();
  const rows = [];
  assert.deepEqual(await context.request('charges', { onLine: (row) => rows.push(row) }), { ok: true, json: null });
  assert.deepEqual(rows, [{}, {}]);
});

test('the 15 second limit aborts the request even when the transport never settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { prepare, sent } = fixture(registry.openrouter, {}, () => new Promise(() => {}));
  const pending = prepare().context.request('credits');
  await Promise.resolve();
  t.mock.timers.tick(14_999);
  assert.equal(sent[0].signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal((await pending).kind, 'timeout');
  assert.equal(sent[0].signal.aborted, true);
});

test('status mapping, fixed body and short provider codes only', async () => {
  for (const [status, kind] of [[401, 'key_rejected'], [403, 'no_permission'], [429, 'rate_limited'], [500, 'provider_down'],
    [599, 'provider_down'], [402, 'bad_answer'], [302, 'bad_answer'], [404, 'bad_answer'], [400, 'bad_answer']]) {
    assert.equal(errorKind(status), kind);
  }
  for (const status of [400, 404]) assert.equal(errorKind(status, true), 'wrong_scope');
  for (const code of ['resource_exhausted', 'private text', 'a'.repeat(65), 'test-api-token-org']) {
    const { prepare, sent } = fixture(registry.depot, {}, () => Response.json({ code }, { status: 503 }));
    const answer = await prepare().context.request('credit');
    assert.equal(answer.code, code === 'resource_exhausted' ? code : null);
    assert.equal(sent[0].body, '{}');
    assert.equal(sent[0].headers['Connect-Protocol-Version'], '1');
  }
});

test('a gateway-named variable cannot authorize either Vercel team endpoint', async () => {
  const name = 'VERCEL_AI_GATEWAY_API_KEY';
  for (const adapter of [registry.vercel, registry['vercel-ai-gateway']]) {
    const candidates = fixture(adapter, { scope: 'team_A', credentials: { gateway: 'AI_GATEWAY_API_KEY', team: name } });
    if (adapter === registry.vercel) delete candidates.profile.credentials.gateway;
    candidates.env[name] = 'test-gateway-key';
    assert.equal(adapter.parseAccount(candidates.profile), null);
    const answer = await candidates.prepare().context.request(adapter === registry.vercel ? 'charges' : 'budgets',
      adapter === registry.vercel ? { onLine() {} } : {});
    assert.equal(answer.kind, 'missing_key');
    assert.equal(candidates.sent.length, 0);
  }
});

test('the same key in two Vercel slots is rejected before any request', async () => {
  const { prepare, env, sent } = fixture(registry['vercel-ai-gateway'], { scope: 'team_A' });
  env.VERCEL_TOKEN = ' ' + env.AI_GATEWAY_API_KEY + '\r\n';
  const { context } = prepare();
  for (const call of ['credits', 'budgets']) assert.equal((await context.request(call)).kind, 'key_rejected');
  assert.equal(sent.length, 0);
});

test('an echoed key interrupted by a control character is rejected', async () => {
  for (const separator of ['\t', '\n']) {
    const { prepare } = fixture(registry.openrouter, {}, () => Response.json({ name: 'test-api-' + separator + 'token-key' }));
    assert.equal((await prepare().context.request('credits')).kind, 'bad_answer');
  }
});

test('a partial HTTP response cannot supply JSON figures', async () => {
  const { prepare } = fixture(registry.openrouter, {}, () => Response.json({ total_credits: 10 }, { status: 206 }));
  assert.equal((await prepare().context.request('credits')).kind, 'bad_answer');
});
