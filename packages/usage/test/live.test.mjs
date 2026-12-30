// The design's adapter for today's status, with made-up accounts only. Vite resolves the design's TypeScript sources.
import assert from 'node:assert/strict'; import test from 'node:test'; import { fileURLToPath } from 'node:url'; import { runnerImport } from 'vite';
const { module: live } = await runnerImport(fileURLToPath(new URL('../src/dashboard/live.ts', import.meta.url)), { configFile: false });
const NOW = Date.UTC(2026, 11, 18, 12); const at = (hours) => new Date(NOW + hours * 3_600_000).toISOString();
const window = (limitId, label, usedPercent, durationMinutes, hours) => ({ limitId, label, kind: 'provider-reported-quota', usedPercent, remainingPercent: usedPercent === null ? null : 100 - usedPercent, remainingKind: 'calculated-estimate', durationMinutes, resetsAt: hours === null ? null : at(hours) });
const account = (id, provider, rest = {}) => ({ id, provider, label: '', source: 'Made-up source', plan: null, observedAt: at(0), state: 'ok', windows: [], resetCredits: null, errors: [], ...rest });
const read = (accounts, history) => live.liveAccounts({ schemaVersion: 1, viewId: 'subset.usage.dashboard@1', generatedAt: at(0), accounts }, history, NOW);

test('names an account by its label, else its email, and shows the email once', () => {
  const [plain, named] = read([account('a', 'claude-code', { email: 'avery@example.com' }), account('b', 'claude-code', { label: 'Studio', email: 'avery@studio.example' })]).accounts;
  assert.deepEqual([plain.name, plain.who], ['avery@example.com', undefined]); assert.deepEqual([named.name, named.who], ['Studio', 'avery@studio.example']);
});
test('keeps every quota apart, with hours to its reset', () => {
  const [item] = read([account('a', 'antigravity', { windows: [window('gemini-5h', 'gemini-5h', 20, 300, 2), window('3p-5h', '3p-5h', 40.4, 300, null), window('gemini-weekly', 'gemini-weekly', null, 10080, 5)] })]).accounts;
  assert.deepEqual(item.quota.map(({ label, used, resetsInH }) => [label, used, resetsInH]), [['Gemini 5-hour', 20, 2], ['Third-party 5-hour', 40.4, null]]);
});
test('says when values are old and a quota has started again', () => {
  const [item] = read([account('a', 'antigravity', { source: 'Antigravity CLI status-line snapshot', observedAt: at(-50), windows: [window('gemini-5h', 'gemini-5h', 90, 300, -40)] })]).accounts;
  assert.equal(item.state, 'older'); assert.match(item.problem, /last time the tool ran, 2d ago\. Some of these quotas have started again/); assert.equal(item.quota[0].resetsInH, null);
});
test('a partial read without quotas says why instead of showing none', () => {
  const [item] = read([account('a', 'devin', { state: 'partial', errors: [{ code: 'made_up', message: 'No quota for this plan.' }] })]).accounts;
  assert.deepEqual([item.state, item.quota, item.gaps, item.unknown], ['partly', undefined, { quota: 'unknown' }, 'No quota for this plan.']);
});
test('a trend keeps every recorded reading, at its time', () => {
  const history = { schemaVersion: 1, series: { a: { 'five_hour\u0000Five-hour quota': [[NOW - 1000, 30], [NOW - 500, 25]] } } };
  const [item] = read([account('a', 'claude-code', { windows: [window('five_hour', 'Five-hour quota', 25, 300, 1)] })], history).accounts;
  assert.deepEqual(item.quota[0].past, [[NOW - 1000, 30], [NOW - 500, 25]]);
});
test('a second connection shows the trend of the first one, also while that is hidden', () => {
  const history = { schemaVersion: 1, series: { a: { 'five_hour\u0000Five-hour quota': [[NOW - 1000, 30], [NOW - 500, 25]] } } };
  const windows = [window('five_hour', 'Five-hour quota', 25, 300, 1)];
  const { visible } = read([account('a', 'codex-chatgpt', { windows, hidden: true }), account('b', 'pi', { windows, service: 'codex-chatgpt', sameAs: 'a' })], history);
  assert.deepEqual(visible.map((item) => [item.id, item.quota[0].past]), [['b', [[NOW - 1000, 30], [NOW - 500, 25]]]]);
});
test('limits that come in groups say which one, the default sign-in and shared tools are named, and credits have a dollar value', () => {
  const [item] = read([account('a', 'antigravity', { windows: [window('gemini-5h', 'gemini-5h', 20, 300, 2), window('3p-5h', '3p-5h', 40, 300, 2)] })]).accounts; assert.deepEqual(item.quota.map((entry) => entry.group), ['Gemini', 'Third-party']);
  const accounts = read([account('claude_default', 'claude-code', { alsoIn: ['omp'] }), account('b', 'pi', { service: 'claude-code' }), account('c', 'codex-chatgpt', { balances: [{ kind: 'provider-reported-credits', currency: 'credits', amount: 100, label: 'Credits' }] })]).accounts;
  assert.deepEqual(accounts.map((entry) => [entry.tag, entry.alsoIn]), [['Default', ['omp']], [undefined, ['pi']], [undefined, undefined]]); assert.match(accounts[2].credits[0].note, /^About \$4(\.00)? at list price$/);
});
test('spend, its limit and balances keep their own places; unknown spend is not zero', () => {
  const spend = { kind: 'provider-reported-spend', currency: 'USD', used: null, limit: 50, includedUsed: null, periodStart: null, periodEnd: null };
  const [item] = read([account('a', 'claude-code', { spend, balances: [{ kind: 'provider-reported-balance', currency: 'USD', amount: 5, label: 'Extra' }, { kind: 'provider-reported-amount', currency: 'USD', amount: 0, label: 'Free', note: 'Unlimited' }] })]).accounts;
  assert.equal(item.spend, undefined); assert.equal(item.caps[0].limit, 50); assert.equal(item.caps[0].used, undefined); assert.deepEqual(item.credits, [{ label: 'Extra', amount: 5, unit: 'USD' }]);
});
test('an account of another tool counts under its service, and one with no page is counted as newer', () => {
  const result = read([account('a', 'pi', { service: 'claude-code' }), account('b', 'hermes')]);
  assert.deepEqual([result.accounts.map((item) => item.provider), result.newer], [['claude-code'], 1]);
});
