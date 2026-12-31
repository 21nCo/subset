import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileModule } from 'svelte/compiler';
import { runnerImport } from 'vite';
import { readUsageStatus } from '../dist/index.js';
import { dashboardAccounts, previewTime } from './fixtures/dashboard-accounts.mjs';

const path = (file) => fileURLToPath(new URL(file, import.meta.url));
const { module: { UsageStore } } = await runnerImport(path('../src/dashboard/store.svelte.ts'), {
  configFile: false,
  resolve: { alias: { '@subset.dev/ui': path('../../ui/src/index.ts') } },
  plugins: [{ name: 'dashboard-runes', enforce: 'pre', transform(source, id) {
    if (!id.endsWith('.svelte.ts')) return;
    return { code: compileModule(stripTypeScriptTypes(source), { filename: id, generate: 'client' }).js.code, map: null };
  } }],
});

const data = dashboardAccounts(previewTime);
const ids = ['router', 'insta', 'missing'];
const snapshot = readUsageStatus({ ...data.status, accounts: data.status.accounts.filter(({ id }) => ids.includes(id)) });
const profiles = data.profiles.profiles.filter(({ id }) => ids.includes(id));
const coded = (code) => Object.assign(new Error('untrusted detail'), { code });
const later = async () => { for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve)); };
const request = { id: 'request-one', number: '4827', secret: 'test-secret', state: 'waiting' };

function make(t, local = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = new UsageStore({
    status: async () => snapshot,
    local: {
      startSession: async () => false, activeLogin: async () => null, profiles: async () => profiles,
      preferences: async () => ({ localCredentials: false, localCredentialsChosen: true }),
      keyStore: async () => ({ ok: true, platform: 'mac' }), loginStart: async () => ({ supported: true, on: false, offer: true }),
      access: async () => ({ browser: 'Chrome', command: 'subset-usage', platform: 'mac' }),
      browsers: async () => ({ browsers: [], lasting: true, update: false }), stopAsking: async () => ({}), ...local,
    },
  });
  return store;
}
const second = async (t, count = 1) => { for (let turn = 0; turn < count; turn++) { t.mock.timers.tick(1000); await later(); } };
const limit = { timeout: 10000 };

test('any call without a session brings the gate, and nothing about accounts stays', limit, async (t) => {
  const store = make(t);
  await store.load();
  assert.equal(store.accounts.length, 3);
  store.open('router');
  store.add('openrouter');
  let release;
  store.client.status = () => new Promise((resolve) => { release = resolve; });
  const reading = store.refresh();
  store.client.local.patch = async () => { throw coded('no_session'); };
  assert.equal(await store.pin('router'), false);
  assert.equal(store.access.gate.step, 'ask');
  release(snapshot);
  await reading;
  assert.deepEqual([store.accounts, store.profiles, store.managedAccounts], [[], [], []]);
  assert.deepEqual([store.detailId, store.addProvider, store.page, store.toast, store.error, store.first], [null, null, 'usage', '', '', true]);
  assert.equal(store.keys.keyStore, null);
  let reads = 0;
  store.client.status = async () => { reads++; return snapshot; };
  await store.refresh();
  assert.equal(reads, 0);
  await later();
  assert.deepEqual([store.access.name, store.access.command], ['Chrome', 'subset-usage']);
});

test('a page asks, polls once a second, survives a failed poll and goes on after the yes', limit, async (t) => {
  const answers = [{ state: 'waiting' }, coded('stopped'), { state: 'yes' }];
  let polls = 0, allowed = false;
  const store = make(t, {
    askBrowser: async () => request,
    browserAnswer: async (asked) => {
      assert.equal(asked, request);
      const answer = answers[polls++];
      if (answer instanceof Error) throw answer;
      allowed = answer.state === 'yes';
      return answer;
    },
  });
  store.client.status = async () => { if (!allowed) throw coded('no_session'); return snapshot; };
  await store.load();
  assert.equal(store.access.gate.step, 'ask');
  await store.access.ask();
  assert.deepEqual([store.access.gate.step, store.access.gate.number, polls], ['waiting', '4827', 0]);
  await second(t);
  await second(t);
  assert.deepEqual([store.access.gate.step, polls], ['waiting', 2]);
  await second(t);
  assert.equal(store.access.gate, null);
  assert.equal(store.toast, 'Chrome can open Subset Usage from now on.');
  assert.equal(store.accounts.length, 3);
  await second(t, 3);
  assert.equal(polls, 3);
});

test('a sign-in that ends with Usage does not promise more', limit, async (t) => {
  const store = make(t, { askBrowser: async () => request, browserAnswer: async () => ({ state: 'yes' }),
    browsers: async () => ({ browsers: [], lasting: false, update: true }), access: async () => ({ browser: null, platform: 'linux' }) });
  store.access.close();
  await later();
  assert.deepEqual([store.access.name, store.access.inText, store.access.command], ['This browser', 'this browser', 'subset usage']);
  await store.access.ask();
  await second(t);
  assert.equal(store.toast, 'This browser can open Subset Usage until it stops.');
});

test('waiting in line, the ends without a yes, Cancel and a page that goes away', limit, async (t) => {
  const stopped = [];
  let answer = { state: 'queued' }, polls = 0, shown = 0;
  const store = make(t, { askBrowser: async () => ({ ...request, state: 'queued' }), browserAnswer: async () => { polls++; return answer; },
    showAgain: async () => { shown++; return { state: 'waiting' }; }, stopAsking: async ({ id }) => { stopped.push(id); } });
  const { access } = store;
  access.close();
  await access.ask();
  assert.equal(access.gate.step, 'queued');
  answer = { state: 'waiting' };
  await second(t);
  assert.equal(access.gate.step, 'waiting');
  await access.showAgain();
  assert.equal(shown, 1);
  for (const state of ['no', 'late', 'unavailable']) {
    answer = { state };
    await second(t);
    assert.equal(access.gate.step, state);
    const before = polls;
    await second(t, 2);
    assert.equal(polls, before, `${state} ends the polling`);
    await access.ask();
  }
  access.cancel();
  assert.deepEqual([access.gate.step, stopped], ['ask', ['request-one']]);
  const retryAt = new Date(Date.now() + 600_000).toISOString();
  store.client.local.askBrowser = async () => ({ state: 'paused', retryAt });
  await access.ask();
  assert.deepEqual([access.gate.step, access.gate.retryAt, access.asking], ['paused', retryAt, false]);
  store.client.local.askBrowser = async () => ({ state: 'full' });
  await access.ask();
  assert.equal(access.gate.step, 'full');
  store.client.local.askBrowser = async () => request;
  await access.ask();
  const before = polls;
  access.stop();
  await second(t, 3);
  assert.equal(polls, before);
});

test('a service that does not answer ends the waiting, and a yes at the moment of Cancel counts', limit, async (t) => {
  let answer = async () => { throw coded('stopped'); };
  const store = make(t, { askBrowser: async () => request, browserAnswer: () => answer() });
  store.access.close();
  await store.access.ask();
  await second(t, 4);
  assert.equal(store.access.gate.step, 'waiting');
  await second(t);
  assert.equal(store.access.gate.step, 'failed');
  let release;
  answer = () => new Promise((resolve) => { release = resolve; });
  await store.access.ask();
  await second(t);
  store.access.cancel();
  assert.equal(store.access.gate.step, 'ask');
  release({ state: 'yes' });
  await later();
  assert.equal(store.access.gate, null);
  assert.equal(store.accounts.length, 3);
});

test('browsers: this one first, removal at once and Undo for ten seconds', limit, async (t) => {
  const row = (id, name, lastUsedAt, current = false) => ({ id, name, addedAt: '2026-12-01T09:00:00.000Z', lastUsedAt, current });
  let list = [row('b2', 'Firefox', '2026-12-15T09:00:00.000Z'), row('b3', 'Chrome', '2026-12-18T09:00:00.000Z'), row('b1', 'Safari', '2026-12-10T09:00:00.000Z', true)];
  const all = list, restored = [];
  const store = make(t, { browsers: async () => ({ browsers: list, lasting: true, update: false }),
    dropBrowsers: async (which) => {
      const out = list.filter(({ id, current }) => which === 'others' ? !current : id === which).map(({ id }) => id);
      list = list.filter(({ id }) => !out.includes(id));
      return out;
    },
    restoreBrowsers: async (ids) => { restored.push(ids); list = all; return ids; } });
  const { access } = store;
  await access.loadBrowsers();
  assert.deepEqual(access.browsers.map(({ id }) => id), ['b1', 'b3', 'b2']);
  await access.drop('b2');
  assert.deepEqual([access.browsers.length, access.removed.text], [2, 'Firefox removed.']);
  await access.undo();
  assert.deepEqual([restored, access.browsers.length, access.removed], [[['b2']], 3, null]);
  await access.drop('others');
  assert.equal(access.removed.text, '2 browsers removed.');
  t.mock.timers.tick(9999);
  assert.ok(access.removed);
  t.mock.timers.tick(1);
  assert.equal(access.removed, null);
  store.client.local.dropBrowsers = async () => { throw new Error('untrusted detail'); };
  await access.drop('b1');
  assert.equal(access.problem, 'Could not remove this. Try again.');
});

test('a stopped service keeps the last values until a later read works', limit, async (t) => {
  const store = make(t);
  store.client.status = async () => { throw coded('stopped'); };
  await store.refresh();
  assert.deepEqual([store.stopped, store.error], [false, 'Subset Usage doesn’t answer. If it has stopped, start it again.']);
  store.client.status = async () => snapshot;
  await store.refresh();
  assert.equal(store.error, '');
  store.client.status = async () => { throw coded('stopped'); };
  store.client.local.profiles = async () => { throw coded('stopped'); };
  await store.refresh();
  assert.deepEqual([store.stopped, store.error, store.toast, store.accounts.length], [true, '', '', 3]);
  store.client.status = async () => snapshot;
  await store.refresh();
  assert.equal(store.stopped, false);
});

test('the start at login is offered once, at the right moment, and copies keys out of variables', limit, async (t) => {
  const calls = [];
  const refused = { state: 'unauthorized', errors: [{ code: 'key_rejected', kind: 'key_rejected', message: 'Refused.' }], gives: [] };
  const store = make(t, { preferences: async () => ({ localCredentials: false, localCredentialsChosen: false }),
    setPreferences: async (localCredentials) => ({ localCredentials, localCredentialsChosen: true }),
    setLoginStart: async (on) => { calls.push(on); return { supported: true, on, offer: false }; },
    setKeys: async (id) => id === 'insta' ? { saved: false, check: refused } : { saved: true, check: { state: 'ok', errors: [], gives: ['credit'] } } });
  await store.load();
  assert.equal(store.login.offered, false, 'The question about local sign-ins comes first');
  await store.answer(false);
  assert.equal(store.login.offered, true);
  store.add();
  assert.equal(store.login.offered, false);
  store.page = 'usage';
  await store.login.accept();
  assert.deepEqual([calls, store.login.on, store.login.offered, store.toast], [[true], true, false, 'Subset Usage starts when you log in.']);
  assert.deepEqual(store.login.byVariable.map(({ id }) => id).sort(), ['insta', 'router'], 'A key that is missing is not counted');
  await store.login.copyKeys();
  assert.equal(store.toast, '1 key copied. Instabox · Studio needs a new key.');
  store.client.local.setLoginStart = async () => { throw new Error('untrusted detail'); };
  assert.equal(await store.login.set(false), false);
  assert.deepEqual([store.login.on, store.login.problem], [true, 'Could not save this setting.']);
});

test('a page whose program is from before the update shows only that, until the program is the same', limit, async (t) => {
  t.after(() => { delete globalThis.document; });
  globalThis.document = { querySelector: (name) => name === 'meta[name="subset-usage-version"]' ? { content: '0.5.0' } : null };
  for (const access of [async () => { throw coded(undefined); }, async () => { throw coded('no_session'); },
    async () => ({ browser: null, platform: 'mac' }), async () => ({ browser: null, platform: 'mac', version: '0.4.9' })]) {
    const store = make(t, { access });
    await store.load();
    assert.equal(store.access.gate.step, 'other-version');
    assert.deepEqual([store.accounts, store.managedAccounts, store.keys.keyStore], [[], [], null]);
    // The link of the new program lets the page in again.
    store.client.local.access = async () => ({ browser: null, platform: 'mac', version: '0.5.0' });
    store.access.open();
    await store.load();
    assert.deepEqual([store.access.gate, store.accounts.length], [null, 3]);
    t.mock.timers.reset();
  }
  // Nothing answers: that says nothing about a version.
  const store = make(t, { access: async () => { throw coded('stopped'); } });
  await store.load();
  assert.equal(store.access.gate, null);
});

test('a view that only reads has no gate', limit, async () => {
  const store = new UsageStore({ status: async () => { throw coded('no_session'); } });
  await store.refresh();
  store.access.close();
  assert.equal(store.access.gate, null);
});
