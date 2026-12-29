import assert from 'node:assert/strict';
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
