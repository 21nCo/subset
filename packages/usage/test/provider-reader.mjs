import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAccount } from '../dist/providers/account.js';

/** Run a key adapter with an Answer (or answer function) for each requested call ID. */
export async function readProvider(adapter, answers, {
  now = Date.parse('2026-12-05T12:00:00Z'), scope, previous,
  credentials = Object.fromEntries(adapter.info.credentials.filter(({ required }) => required)
    .map(({ slot, suggestedEnv }) => [slot, suggestedEnv])),
} = {}) {
  const account = {
    id: 'test-account', label: 'Test account', provider: adapter.info.id, credentials, scope,
  };
  const result = await adapter.read(account, {
    now: () => now,
    hasKey: (slot) => Object.hasOwn(credentials, slot),
    async request(id, options) {
      assert.ok(adapter.calls.some((call) => call.id === id), `Undeclared call ${id}`);
      assert.ok(Object.hasOwn(answers, id), `No answer supplied for ${id}`);
      const answer = answers[id];
      return typeof answer === 'function' ? answer(options) : answer;
    },
  });
  return buildAccount(adapter, account, result, now, previous);
}

export async function expectMissingVariable(prepare, reply) {
  let sent = 0;
  const request = prepare(async () => { sent++; return reply(); }, { env: {} });
  if ('invalid' in request) assert.equal(request.invalid, 'missing_key');
  const account = await request.read();
  assert.equal(account.state, 'unauthorized');
  assert.equal(account.errors[0].kind, 'missing_key');
  assert.equal(sent, 0);
}

export async function expectHttpFailures(prepare, errorCount) {
  for (const [status, kind, state] of [
    [401, 'key_rejected', 'unauthorized'], [403, 'no_permission', 'unauthorized'],
    [502, 'provider_down', 'unavailable'], [200, 'bad_answer', 'unavailable'],
  ]) {
    const account = await prepare(async () => Response.json([], { status })).read();
    assert.equal(account.state, state);
    assert.deepEqual(account.errors.map((error) => error.kind), Array(errorCount).fill(kind));
  }
}

export function testCreditTransport(name, transport, malformed, read, full) {
  test(`${name} reports a missing variable without sending the request`, async () => {
    const request = transport(() => Response.json(full), {});
    const account = await request.read();
    assert.equal(request.sent.length, 0);
    assert.equal(account.state, 'unauthorized');
    assert.equal(account.errors[0].kind, 'missing_key');
  });

  for (const [failure, status, headers, kind, state, retryAfterMs] of [
    ['refused key', 401, {}, 'key_rejected', 'unauthorized', null],
    ['missing permission', 403, {}, 'no_permission', 'unauthorized', null],
    ['429 with Retry-After', 429, { 'Retry-After': '42' }, 'rate_limited', 'unavailable', 42_000],
    ['429 without Retry-After', 429, {}, 'rate_limited', 'unavailable', null],
    ['provider failure', 503, {}, 'provider_down', 'unavailable', null],
    ['payment error', 402, {}, 'bad_answer', 'unavailable', null],
  ]) {
    test(`${name} forwards ${failure} through the shared account reader`, async () => {
      const account = await transport(() => Response.json({ message: 'Private provider sentence' }, { status, headers })).read();
      assert.equal(account.state, state);
      assert.equal(account.errors[0].kind, kind);
      assert.equal(account.failures[0].retryAfterMs, retryAfterMs);
      assert.deepEqual(account.measures, []);
      assert.doesNotMatch(JSON.stringify(account), /Private provider sentence/);
      if (status === 401) assert.match(account.errors[0].message, /and restart Subset/);
    });
  }

  test(`${name} distinguishes a timeout and a wrong response shape`, async (t) => {
    assert.equal((await read(malformed)).errors[0].kind, 'bad_answer');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = transport(() => new Promise(() => {})).read();
    await Promise.resolve();
    t.mock.timers.tick(15_000);
    const account = await pending;
    assert.equal(account.errors[0].kind, 'timeout');
    assert.equal(account.state, 'unavailable');
  });
}
