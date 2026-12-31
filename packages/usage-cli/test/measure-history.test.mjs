import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isUsageStatus } from '@subset.dev/usage-core';
import { isMeasureHistory } from '@subset.dev/usage-core/measure-history';
import { noDevFn, startServe } from './serve-fixture.mjs';

test('hidden accounts record quota, credit and reported spend once a day, removal and clearing affect both files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'subset-days-'));
  const web = join(root, 'web');
  const data = join(root, 'data');
  const preload = join(root, 'reader.mjs');
  const profilesFile = join(root, 'profiles.json');
  const measures = join(data, 'usage-measures.json');
  const quota = join(data, 'usage-history.json');
  let server;
  t.after(async () => { await server?.stop(); await rm(root, { recursive: true, force: true }); });
  await mkdir(web);
  await mkdir(data);
  await writeFile(join(web, 'index.html'), '<title>Usage</title>');
  await writeFile(join(root, 'usage-preferences.json'), JSON.stringify({ defaultClaudeDismissed: true }));
  await writeFile(measures, 'unreadable');
  // Make both reads fall on the same day, including across a real midnight.
  await writeFile(preload, `import { registry } from '${import.meta.resolve('@subset.dev/usage-core/providers/registry')}';
    let reads = 0;
    const start = Date.parse('2026-10-21T12:00:00Z');
    Date.now = () => start + 1000 * reads;
    registry.openrouter.minIntervalMs = 0;
    globalThis.fetch = async () => { throw new Error('Unexpected request'); };
    registry.openrouter.read = async () => {
      const amount = ++reads;
      const common = { unit: 'USD', basis: 'provider-reported' };
      return {
        identity: 'same-private-id',
        parts: [{ callId: 'credits', measures: [
          { ...common, type: 'credit', id: 'balance', label: 'Balance', amount, expiresAt: null },
          { ...common, type: 'spend', id: 'use', label: 'Use', amount, periodStart: '2026-10-01', periodEnd: '2026-11-01' },
        ], windows: [{ limitId: 'daily', label: 'Daily', kind: 'provider-reported-quota', usedPercent: amount,
          remainingPercent: 100 - amount, remainingKind: 'calculated-estimate', durationMinutes: 1440, resetsAt: null }] }],
        spendDays: [{ measureId: 'use', date: '2026-10-20', amount: amount + 10, currency: 'USD', timeZone: 'UTC', basis: 'reported' }],
      };
    };`);
  server = await startServe({
    HOME: root, PATH: process.env.PATH, TZ: 'UTC', SUBSET_USAGE_WEB_DIR: web, SUBSET_USAGE_DATA_DIR: data,
    SUBSET_USAGE_PROFILES_FILE: profilesFile, NODE_OPTIONS: noDevFn + ' --import=' + pathToFileURL(preload).href,
    OPENROUTER_WORK: 'test-api-token', OPENROUTER_OTHER: 'test-api-token-other',
  });
  await server.signIn();
  const api = async (path, method, body) => {
    const response = await server.request('/api/' + path, method, body);
    const raw = await response.text();
    assert.doesNotMatch(raw, /same-private-id|test-api-token|spendDays|rejectedSlots/);
    assert.ok(response.ok, raw);
    return JSON.parse(raw);
  };
  assert.deepEqual(await api('measure-history'), { schemaVersion: 1, series: {} });
  assert.equal(await readFile(measures, 'utf8'), 'unreadable');
  const add = (key) => api('profiles', 'POST', { provider: 'openrouter', credentials: { key }, scope: 'work' });
  const { id } = await add('OPENROUTER_WORK');
  await api('profiles/' + id, 'PATCH', { label: 'Work', hidden: true, pinned: true });
  const profile = (await api('profiles')).profiles[0];
  assert.deepEqual([profile.credentials, profile.scope, profile.hidden, profile.pinned], [{ key: 'OPENROUTER_WORK' }, 'work', true, true]);
  for (const amount of [1, 2]) {
    const status = await api('status');
    assert.ok(isUsageStatus(status));
    const [first] = status.accounts;
    assert.deepEqual([first.id, first.hidden, first.pinned, first.measures[0].amount], [id, true, true, amount]);
    const history = await api('measure-history');
    assert.ok(isMeasureHistory(history));
    const { independent, ...recorded } = JSON.parse(await readFile(measures, 'utf8'));
    assert.deepEqual(history, recorded);
    assert.deepEqual(history, independent);
    const { balance, use } = history.series[id];
    assert.deepEqual(balance.days, [{ date: '2026-10-21', at: first.observedAt, amount }]);
    assert.deepEqual(use.days, [{ date: '2026-10-20', amount: amount + 10, basis: 'reported' }]);
    assert.equal(use.last.amount, amount);
    assert.equal((await api('history')).series[id]['daily\u0000Daily'].at(-1)[1], amount);
  }
  const copy = (await readdir(data)).find((name) => name.startsWith('usage-measures.json.unreadable-'));
  assert.equal(await readFile(join(data, copy), 'utf8'), 'unreadable');
  const other = await add('OPENROUTER_OTHER');
  const both = await api('status');
  assert.deepEqual(both.accounts.map((account) => [account.id, account.sameAs]), [[id, undefined], [other.id, id]]);
  for (const file of [measures, quota, join(root, 'usage-accounts.json')]) {
    assert.equal((await stat(file)).mode & 0o077, 0);
    assert.doesNotMatch(await readFile(file, 'utf8'), /test-api-token|same-private-id/);
  }
  await api('profiles/' + id, 'DELETE', { confirmation: id });
  for (const route of ['history', 'measure-history']) assert.deepEqual(Object.keys((await api(route)).series), [other.id]);
  assert.deepEqual(await api('history', 'DELETE'), { cleared: true });
  for (const file of [measures, quota, join(data, copy)]) await assert.rejects(stat(file), { code: 'ENOENT' });
  for (const route of ['history', 'measure-history']) assert.deepEqual((await api(route)).series, {});
  assert.doesNotMatch(server.stderr() + server.stdout(), /test-api-token|same-private-id/);
});
