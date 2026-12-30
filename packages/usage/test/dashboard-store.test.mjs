import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileModule } from 'svelte/compiler';
import { runnerImport } from 'vite';
import { readUsageStatus } from '../dist/index.js';
import { dashboardAccounts, previewTime } from './fixtures/dashboard-accounts.mjs';

const path = (file) => fileURLToPath(new URL(file, import.meta.url));
// Compile the two rune modules as the browser does, without starting an app or rendering a component.
const { module: { UsageStore, SetupForm } } = await runnerImport(path('../src/dashboard/store.svelte.ts'), {
  configFile: false,
  resolve: { alias: { '@subset.dev/ui': path('../../ui/src/index.ts') } },
  plugins: [{ name: 'dashboard-runes', enforce: 'pre', transform(source, id) {
    if (!id.endsWith('.svelte.ts')) return;
    return { code: compileModule(stripTypeScriptTypes(source), { filename: id, generate: 'client' }).js.code, map: null };
  } }],
});

const data = dashboardAccounts(previewTime, { omitted: 2 });
const snapshot = readUsageStatus(data.status);
const later = () => new Promise((resolve) => setImmediate(resolve));
function pending() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { resolve, promise };
}
function storage(t, old = {}) {
  const entries = new Map(Object.entries(old).map(([key, value]) => ['subset.usage.' + key, value]));
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value),
  } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete globalThis.localStorage; });
  return (key) => entries.get('subset.usage.' + key);
}
function make(local = {}) {
  const store = new UsageStore({
    status: async () => snapshot, history: async () => data.history, measureHistory: async () => data.measures,
    local: {
      startSession: async () => false, activeLogin: async () => null, profiles: async () => data.profiles.profiles,
      variables: async () => data.variables, storedLogins: async () => data.logins,
      preferences: async () => ({ localCredentials: false, localCredentialsChosen: false }),
      setPreferences: async (localCredentials) => ({ localCredentials, localCredentialsChosen: true }), ...local,
    },
  });
  // Keep notices for inspection without leaving any timer behind.
  store.say = (text, error = false) => { store.toast = text; store.toastError = error; };
  return store;
}

test('overlapping answers, older observations and a failed refresh keep the last good status', async (t) => {
  storage(t);
  const first = pending(), second = pending();
  const reads = [first, second];
  const store = new UsageStore({ status: () => reads.shift().promise });
  const slow = store.refresh();
  assert.ok(store.first && store.busy);
  const fast = store.refresh();
  second.resolve(snapshot);
  await fast;
  first.resolve({ ...snapshot, status: { ...snapshot.status, accounts: [] } });
  await slow;
  assert.equal(store.newer, 2);
  assert.deepEqual(store.hiddenOnes.map(({ id }) => id), ['hidden']);
  assert.equal(store.first || store.busy, false);
  const previous = store.find('router').spend.amount;
  store.receive({ ...snapshot, status: { ...snapshot.status, generatedAt: new Date(previewTime - 1).toISOString(), accounts: [] } });
  store.client.status = async () => { throw new Error('untrusted detail'); };
  await store.refresh();
  assert.equal(store.find('router').spend.amount, previous);
  assert.equal(store.error, 'Subset Usage doesn’t answer. If it has stopped, start it again.');
  assert.equal(await store.pin('current'), false);
  assert.equal(await store.remove('current'), false);
  assert.equal(await store.useReset('current'), false);
  assert.equal(await store.clearHistory(), false);
  store.add();
  assert.equal(store.page, 'usage');
});

test('preserves each browser’s settings, migrates existing pins only once and isolates the agent', async (t) => {
  const get = storage(t, { theme: 'dark', percentMode: 'remaining', showCredits: 'false', showTrends: 'false',
    sort: 'recent', autoRefresh: '15', pinned: '["studio","studio","gone","router"]', 'mcp.sort': 'expiring', 'mcp.trends': 'false' });
  const calls = [];
  const store = make({ patch: async (...args) => { calls.push(args); } });
  await store.load();
  assert.deepEqual(calls, [['studio', { pinned: true }]]);
  assert.equal(get('pinsMoved'), 'true');
  assert.ok(store.find('studio').pinned);
  assert.equal(get('pinned'), '["studio","studio","gone","router"]');
  assert.equal(store.appearance.mode, 'dark');
  assert.deepEqual([store.percent, store.money, store.trends, store.order, store.autoRefresh], ['left', false, false, 'recent', '15']);
  store.setLook('coding', { bars: 'dots', percent: 'left' });
  store.setPart('openrouter', 'credit', false);
  store.percent = 'used';
  store.remember();
  assert.deepEqual(JSON.parse(get('look')).kinds, { coding: { bars: 'dots' } });
  assert.equal(store.onCard(store.find('router')).credits, undefined);
  assert.ok(store.find('router').credits);
  const next = make({ patch: async () => { calls.push('again'); } });
  await next.refresh();
  assert.equal(calls.length, 1);
  assert.equal(next.percent, 'used');
  assert.equal(next.lookOf('coding').bars, 'dots');
  next.setLook(null, { bars: 'line' });
  assert.equal(next.lookOf('coding').bars, 'line');
  const agent = new UsageStore({ status: async () => {} });
  assert.deepEqual([agent.order, agent.trends, agent.money, agent.autoRefresh], ['expiring', false, true, '0']);
  agent.appearance.mode = 'light';
  agent.autoRefresh = '5';
  agent.remember();
  assert.equal(JSON.parse(get('appearance')).mode, 'dark');
  assert.equal(JSON.parse(get('mcp.look')).mode, undefined);
  assert.equal(get('autoRefresh'), '15');
});

test('the tile size is Medium until chosen, for all kinds or for one alone', (t) => {
  const get = storage(t, { look: '{"bars":"dots","percent":"left","trends":true,"kinds":{"coding":{"bars":"line"}}}' });
  const store = make();
  assert.deepEqual([store.tileSize, store.lookOf('coding').tileSize, store.bars], ['medium', 'medium', 'dots']);
  store.setLook('coding', { tileSize: 'large' });
  assert.deepEqual([store.lookOf('coding').tileSize, store.lookOf('ai').tileSize, store.lookOf(null).tileSize], ['large', 'medium', 'medium']);
  store.remember();
  assert.deepEqual(JSON.parse(get('look')).kinds.coding, { bars: 'line', tileSize: 'large' });
  assert.equal(make().lookOf('coding').tileSize, 'large');
  store.setLook(null, { tileSize: 'small' });
  assert.equal(store.lookOf('coding').tileSize, 'small');
  store.setDensity('compact');
  assert.equal(store.tileSize, 'small');
  store.remember();
  assert.deepEqual([make().tileSize, make().density], ['small', 'compact']);
  for (const tileSize of ['huge', 3, null]) {
    localStorage.setItem('subset.usage.look', JSON.stringify({ tileSize }));
    assert.equal(make().tileSize, 'medium');
  }
  localStorage.setItem('subset.usage.look', JSON.stringify({ tileSize: 'large', kinds: { coding: { tileSize: 'huge' } } }));
  assert.deepEqual([make().lookOf('coding').tileSize, make().lookOf('ai').tileSize], ['medium', 'large']);
});

test('malformed choices and storage denial use defaults and keep the view usable', (t) => {
  storage(t, { look: '{"bars":"unknown","kinds":null}', appearance: '{', autoRefresh: '20' });
  const store = make();
  assert.deepEqual([store.bars, store.appearance.mode, store.autoRefresh], ['segments', 'system', '5']);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('disabled'); } });
  assert.doesNotThrow(() => make().remember());
});

test('hide and show save only visibility, keep a pin and offer Undo for ten seconds', async (t) => {
  storage(t, { look: '{"density":"compact"}' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let saves = true;
  const store = make({ patch: async (...args) => {
    calls.push(args);
    if (!saves) throw new Error('Test write failed');
  } });
  delete store.say;
  await store.refresh();
  assert.equal(store.density, 'compact');
  store.remember();
  assert.equal(make().density, 'compact');
  assert.equal(new UsageStore({ status: async () => {} }).density, 'comfortable');
  const originalSpend = store.visible.find(({ id }) => id === 'router').spend.amount;
  const reading = pending();
  store.client.status = () => reading.promise;
  const refresh = store.refresh();
  assert.equal(await store.hide('router'), true);
  reading.resolve({ ...snapshot, status: { ...snapshot.status, generatedAt: new Date(Date.parse(snapshot.status.generatedAt) + 1000).toISOString() } });
  await refresh;
  assert.equal(store.syncedAt, Date.parse(snapshot.status.generatedAt) + 1000);
  assert.ok(!store.visible.some(({ id }) => id === 'router'));
  assert.ok(store.find('router').pinned);
  const copy = store.visible.find(({ id }) => id === 'copy');
  assert.equal(copy.sameAsId, undefined);
  assert.equal(copy.spend.amount, originalSpend);
  store.say('Updated another setting');
  t.mock.timers.tick(9999);
  assert.equal(store.undoId, 'router');
  t.mock.timers.tick(1);
  assert.equal(store.undoId, null);
  assert.equal(store.toast, '');
  saves = false;
  assert.equal(await store.show(['router']), false);
  assert.match(store.toast, /Could not show/);
  assert.ok(store.find('router').hidden);
  saves = true;
  assert.equal(await store.show(['router']), true);
  assert.ok(store.visible.some(({ id, pinned }) => id === 'router' && pinned));
  assert.deepEqual(calls, [['router', { hidden: true }], ['router', { hidden: false }], ['router', { hidden: false }]]);
});

test('clearing both histories wins over in-flight reads and the clock advances freshness without a new request', async (t) => {
  storage(t);
  const store = make({ clearHistory: async () => {} });
  await store.refresh();
  store.tick(previewTime);
  assert.equal(store.find('insta').spend.past.at(-1), 1);
  assert.ok(store.find('current').quota[0].past.length);
  const slow = pending();
  store.client.history = () => slow.promise;
  const refresh = store.refresh();
  await later();
  assert.ok(await store.clearHistory());
  slow.resolve(data.history);
  await refresh;
  store.tick(previewTime + 3600000);
  assert.equal(store.find('current').quota[0].past, undefined);
  assert.ok(store.find('insta').spend.past.every((value) => value === null));
  assert.equal(store.find('current').state, 'older');
});

test('opting out drops old usage even when the status fetch fails', async (t) => {
  storage(t);
  const store = make({ preferences: async () => ({ localCredentials: true, localCredentialsChosen: true }) });
  await store.load();
  assert.ok(store.localSignIns && store.find('current') && store.history.series.current);
  store.client.status = async () => { throw new Error('network error'); };
  await store.answer(false);
  assert.equal(store.localSignIns, false);
  assert.equal(store.find('current')?.state, 'no-reading');
  assert.equal(store.accounts.some(({ id }) => id === 'current'), false);
  assert.equal(store.history?.series.current, undefined);
  assert.equal(store.error, 'Subset Usage doesn’t answer. If it has stopped, start it again.');
});

test('local actions use real IDs and retry a lost reset response with the same request ID', async (t) => {
  storage(t);
  const calls = [], requests = [];
  const store = make({
    patch: async (...args) => { calls.push(args); }, remove: async (id) => { calls.push(id); },
    collector: async (...args) => { calls.push(args); },
    reset: async (id, key) => {
      requests.push([id, key]);
      if (requests.length === 1) throw new Error('lost');
      return { outcome: 'reset' };
    },
  });
  await store.load();
  assert.equal(store.asking, true);
  await store.answer(true);
  assert.equal(store.asking, false);
  assert.equal(store.localSignIns, true);
  await store.loadOptions();
  assert.ok(store.storedLogins.pi.length);
  await store.answer(false);
  assert.deepEqual(store.storedLogins, {});
  await store.install('field');
  await store.install('default');
  await store.pin('router');
  await store.rename('studio', '  Test  ');
  await store.remove('studio');
  assert.deepEqual(calls, [['field', true], ['default', false], ['router', { pinned: false }], ['studio', { label: 'Test' }], 'studio']);
  assert.equal(await store.useReset('current'), false);
  assert.equal(await store.useReset('current'), true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.match(store.toast, /Reset used/);
});

test('ChatGPT recovery, waiting, cancellation during a poll, failure and completion', async (t) => {
  storage(t);
  const slow = pending();
  const active = { id: 'example', state: 'pending', authUrl: 'https://auth.openai.com/example' };
  const store = make({ activeLogin: async () => active, login: () => slow.promise,
    cancelLogin: async (id) => ({ id, state: 'cancelled' }), startLogin: async () => ({ id: active.id, state: 'starting' }) });
  await store.load();
  assert.equal(store.signIn.authUrl, active.authUrl);
  assert.equal(await store.startLogin('duplicate'), false);
  const poll = store.pollConnection();
  await store.cancelConnection();
  slow.resolve(active);
  await poll;
  assert.equal(store.signIn, null);
  assert.equal(store.toast, 'Sign-in cancelled.');
  await store.startLogin('Work');
  store.client.local.login = async (id) => ({ id, state: 'pending' });
  await store.pollConnection();
  assert.equal(store.signIn.authUrl, active.authUrl);
  store.client.local.login = async (id) => ({ id, state: 'error', error: 'Sign-in timed out.' });
  await store.pollConnection();
  assert.equal(store.signIn.failed, 'Sign-in timed out.');
  store.dismissConnection();
  assert.equal(store.signIn, null);
  await store.startLogin('Work');
  store.client.local.login = async (id) => ({ id, state: 'validating' });
  await store.pollConnection();
  assert.equal(store.signIn.state, 'validating');
  store.client.local.login = async (id) => ({ id, state: 'connected' });
  await store.pollConnection();
  assert.equal(store.signIn, null);
  assert.equal(store.toast, 'ChatGPT account connected.');
});

test('the visible tab alone refreshes on its interval, with rearming and teardown', async (t) => {
  const get = storage(t);
  const timers = new Map();
  t.mock.method(globalThis, 'setInterval', (fn, delay) => { timers.set(delay, fn); return delay; });
  t.mock.method(globalThis, 'clearInterval', (id) => timers.delete(id));
  globalThis.window = new EventTarget();
  globalThis.document = { hidden: true };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const store = make();
  let reads = 0;
  store.client.status = async () => { reads++; return snapshot; };
  const stop = store.start();
  await later();
  assert.equal(reads, 1);
  timers.get(300000)();
  assert.equal(reads, 1);
  document.hidden = false;
  timers.get(300000)();
  await later();
  assert.equal(reads, 2);
  for (const interval of ['15', '30', '0']) {
    store.autoRefresh = interval;
    assert.equal(get('autoRefresh'), interval);
    if (interval !== '0') assert.ok(timers.has(Number(interval) * 60000));
  }
  assert.equal(timers.size, 2);
  stop();
  assert.equal(timers.size, 0);
});

test('the form for a variable refuses pasted keys, validates IDs and checks the exact two-slot body before adding', async (t) => {
  storage(t);
  const calls = [];
  const store = make({ check: async (body) => { calls.push(['check', body]); return { state: 'ok', errors: [], gives: ['credit'] }; },
    add: async (body) => { calls.push(['add', body]); return { id: 'example' }; } });
  const form = new SetupForm(store, 'vercel-ai-gateway');
  form.method('env');
  await store.loadOptions();
  assert.deepEqual(form.fields.map(({ slot, required }) => [slot, required]), [['gateway', true], ['team', false]]);
  assert.ok(form.fields.every((field) => field.alsoAllows));
  assert.match(form.scopeField.label, /Team ID/);
  let prevented = false;
  form.paste('gateway', { preventDefault() { prevented = true; }, clipboardData: { getData: () => 'test-api-token' } });
  assert.ok(prevented);
  assert.equal(form.draft.credentials.gateway, '');
  assert.equal(await form.submit(), false);
  form.draft.credentials.gateway = 'test-api-token';
  assert.match(form.fieldError('gateway'), /variable name/);
  assert.equal(await form.submit(), false);
  form.draft.credentials.gateway = 'AI_GATEWAY_NOT_SET';
  assert.equal(await form.submit(), false);
  assert.match(form.check.text, /restart Subset/);
  form.pick('gateway', 'AI_GATEWAY_STUDIO_KEY');
  assert.equal(form.ready, true);
  form.pick('team', 'VERCEL_TEAM_TOKEN');
  form.draft.scope = 'bad';
  assert.equal(form.ready, false);
  form.draft.scope = 'team_example';
  form.draft.name = 'Work';
  assert.equal(await form.submit(), true);
  const body = { provider: 'vercel-ai-gateway', label: 'Work', scope: 'team_example',
    credentials: { gateway: 'AI_GATEWAY_STUDIO_KEY', team: 'VERCEL_TEAM_TOKEN' } };
  assert.deepEqual(calls, [['check', body], ['add', body]]);
});

test('refusal and editing while checking never add an unchecked account', async (t) => {
  storage(t);
  let added = 0;
  const store = make({ check: async () => ({ state: 'unauthorized', errors: [{ kind: 'key_rejected' }], gives: [] }),
    add: async () => { added++; return { id: 'example' }; } });
  const form = new SetupForm(store, 'openrouter');
  form.method('env');
  await store.loadOptions();
  form.pick('key', 'OPENROUTER_BILLING_KEY');
  assert.equal(await form.submit(), false);
  assert.match(form.check.text, /restart Subset/);
  const slow = pending();
  store.client.local.check = () => slow.promise;
  const saving = form.submit();
  form.draft.name = 'Edited';
  slow.resolve({ state: 'ok', errors: [], gives: [] });
  assert.equal(await saving, false);
  assert.equal(added, 0);
});

test('existing sign-ins, folders, quick adds and stored logins keep their own operations', async (t) => {
  storage(t);
  const calls = [];
  const store = make({
    quickAdd: async (which) => { calls.push(which); return { id: 'example' }; },
    add: async (body) => { calls.push(body); return { id: 'example' }; },
    collector: async (...args) => { calls.push(args); },
  });
  store.client.status = async () => ({ ...snapshot, status: { ...snapshot.status, accounts: [] } });
  const form = new SetupForm(store, 'codex-chatgpt');
  form.draft.value = 'current';
  assert.equal(await form.submit(), false);
  form.choose('claude-code');
  form.draft.value = 'claude-default';
  assert.equal(await form.submit(), false);
  assert.deepEqual(calls, []);
  await store.answer(true);
  form.choose('codex-chatgpt');
  form.draft.value = 'current';
  assert.ok(await form.submit());
  form.choose('claude-code');
  form.draft.value = 'claude-default';
  assert.ok(await form.submit());
  await store.answer(false);
  form.draft.value = 'folder';
  form.draft.folder = '/example';
  assert.ok(await form.submit());
  form.choose('omp');
  assert.equal(form.needsLocal, true);
  await store.answer(true);
  await store.loadOptions();
  form.draft.value = form.signins[0].value;
  assert.ok(await form.submit());
  assert.deepEqual(calls, ['current', 'claude-default', { provider: 'claude-code', label: '', claudeConfigDir: '/example' },
    ['example', true], { provider: 'omp', label: '', login: 'claude', entryId: 'example' }]);
});

test('setup blocks a refused optional second key and survives a failed variable lookup', async (t) => {
  storage(t);
  let adds = 0;
  const store = make({ check: async () => ({ state: 'partial', errors: [{ kind: 'key_rejected' }], gives: ['credit'] }),
    add: async () => { adds++; return { id: 'example' }; } });
  const form = new SetupForm(store, 'vercel-ai-gateway');
  form.method('env');
  await store.loadOptions();
  form.pick('gateway', 'AI_GATEWAY_STUDIO_KEY');
  form.pick('team', 'VERCEL_TEAM_TOKEN');
  form.draft.scope = 'team_example';
  assert.equal(await form.submit(), false);
  assert.match(form.check.text, /restart Subset/);
  store.client.local.variables = async () => { throw new Error('unavailable'); };
  await store.loadOptions();
  assert.match(form.variablesError, /Could not load variable names/);
  assert.equal(form.ready, false);
  assert.equal(adds, 0);
});
