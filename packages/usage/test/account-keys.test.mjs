// Pasted keys: adding an account with one, and the key of an account. Every client here is made up, and so is every key.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileModule } from 'svelte/compiler';
import { runnerImport } from 'vite';

const path = (file) => fileURLToPath(new URL(file, import.meta.url));
// One entry for all modules, so that they share the same state as on the page.
const entry = 'virtual:account-keys';
const from = (file) => JSON.stringify(path(`../src/dashboard/${file}`));
const { module } = await runnerImport(entry, {
  configFile: false,
  resolve: { alias: { '@subset.dev/ui': path('../../ui/src/index.ts') } },
  plugins: [{ name: 'dashboard-runes', enforce: 'pre',
    resolveId: (id) => id === entry ? `\0${entry}` : undefined,
    load: (id) => id === `\0${entry}` ? ['store.svelte.ts', 'client.ts', 'keys.ts', 'model.ts', 'place.ts'].map((file) => `export * from ${from(file)};`).join('\n') : undefined,
    transform(source, id) {
      if (!id.endsWith('.svelte.ts')) return;
      return { code: compileModule(stripTypeScriptTypes(source), { filename: id, generate: 'client' }).js.code, map: null };
    } }],
});
const { UsageStore, SetupForm, DashboardError, checkStop, causeStop, stopText, readsText, placeWords, here, provider,
  setupProviders, sourceText, totals, needsKey, STATE } = module;

const limit = { timeout: 5000 };
const later = () => new Promise((resolve) => setImmediate(resolve));
const ok = { state: 'ok', errors: [], gives: ['quota', 'credit', 'spend', 'budget'] };
const failed = (kind, state = 'unavailable', gives = []) => ({ state, gives, errors: [{ code: kind, kind, message: 'Made up.' }] });
const refused = (code) => { throw new DashboardError('Made up.', code); };
const observed = () => new Date(Date.now() - 60_000).toISOString();
const account = (id, name, rest = {}) => ({ id, provider: name, label: 'Northwind', source: `${name} API`, plan: null, observedAt: observed(),
  state: 'ok', windows: [], resetCredits: null, errors: [], ...rest });
const profile = (id, name, rest = {}) => ({ id, label: 'Northwind', provider: name, managed: false, current: false, ...rest });
const lost = (code) => [{ code, kind: 'missing_key', message: 'Made up.' }];

/** A store with a client that writes its calls down. */
async function make({ local = {}, accounts = [], profiles = [], platform = 'mac', keyStore = { ok: true, platform } } = {}) {
  const calls = [];
  const state = { accounts, profiles };
  const note = (name, answer) => async (...args) => { calls.push([name, ...args]); return answer; };
  const store = new UsageStore({
    status: async () => ({ status: { schemaVersion: 1, viewId: 'subset.usage.dashboard@1', generatedAt: new Date().toISOString(), accounts: state.accounts }, leftOut: 0 }),
    local: { profiles: async () => state.profiles, variables: async () => ({}), storedLogins: async () => ({}), keyStore: async () => keyStore,
      check: note('check', ok), add: note('add', { id: 'added' }), teams: note('teams', null),
      setKeys: note('setKeys', { saved: true, check: ok }), removeKeys: note('removeKeys', {}), ...local },
  });
  const said = [];
  store.say = (text) => { said.push(text); };
  await Promise.all([store.keys.load(), store.refresh()]);
  return { store, calls, said, state };
}
function paste(form, slot, key) { form.draft.keys[slot] = key; form.typed(slot); }
const nowhere = (value, key) => assert.ok(!JSON.stringify(value).includes(key), 'The key stands nowhere else');

test('the computer’s words follow the platform, and are neutral until it is known', () => {
  assert.deepEqual([placeWords('mac').store, placeWords('mac').computer, placeWords('mac').password], ['your Mac’s Keychain', 'your Mac', 'your Mac password']);
  assert.deepEqual([placeWords('windows').store, placeWords('windows').computer], ['Windows Credential Manager', 'your computer']);
  for (const platform of ['linux', undefined, 'other']) assert.equal(placeWords(platform).store, 'your computer’s key store');
});

test('a check says whose fault it is: the key, the ID or nobody’s', () => {
  assert.equal(checkStop(ok), null);
  assert.equal(checkStop({ ...failed('no_permission', 'partial', ['credit']) }), null);
  for (const [kind, fail] of [['key_rejected', 'refused'], ['no_permission', 'narrow'], ['plan_required', 'narrow'], ['wrong_scope', 'id'],
    ['provider_down', 'offline'], ['timeout', 'offline'], ['rate_limited', 'offline'], ['bad_answer', 'other']]) {
    assert.equal(checkStop(failed(kind)).fail, fail, kind);
  }
  assert.equal(checkStop(null).fail, 'other');
  assert.equal(checkStop({ state: 'partial', gives: ['credit'], errors: [{ kind: 'key_rejected', message: 'Vercel refused this token: made up' }] }).slot, 'team');
  for (const [code, fail] of [['locked', 'locked'], ['refused', 'denied'], ['failed', 'unsaved'], ['unavailable', 'nowhere']]) {
    assert.equal(causeStop(new DashboardError('Made up.', `key_store_${code}`)).fail, fail);
  }
  assert.equal(causeStop(new Error('test-key-one')).text, undefined);
});

test('the approved words, with each provider’s own word for its key', () => {
  const words = placeWords('mac');
  const say = (id, fail, more) => stopText(provider(id), { fail, ...more }, words);
  assert.equal(say('openrouter', 'refused'), 'OpenRouter doesn’t accept this key. Copy it again, or make a new one.');
  assert.equal(say('openrouter', 'narrow'), 'OpenRouter accepts this key, but it can’t read quotas, credits, spend or budgets. Paste a management key with Billing, Activity and Budgets on Read Only.');
  assert.equal(say('openrouter', 'offline'), 'There was no answer from OpenRouter, so your key couldn’t be checked. Check your internet connection, wait a minute and try again. It is still in the field.');
  assert.equal(say('openrouter', 'locked'), 'Your key works, but it isn’t saved yet: your Mac’s Keychain is locked, or a window of your Mac is still waiting for you. Answer or close that window, try again, and enter your Mac password when it asks.');
  assert.equal(say('openrouter', 'denied'), 'Your key works, but it isn’t saved yet: your Mac didn’t let Subset use the Keychain, or couldn’t ask you. Try again at your Mac, and choose Allow when it asks.');
  assert.equal(say('openrouter', 'unsaved'), 'Your key works, but it isn’t saved yet. Your Mac’s Keychain may be locked, your Mac password may have been wrong, or access wasn’t allowed. Unlock it and try again.');
  assert.match(say('depot', 'refused'), /accept this token/);
  assert.match(say('vercel-ai-gateway', 'refused', { slot: 'team' }), /^Vercel doesn’t accept this token/);
  assert.doesNotMatch(say('openrouter', 'locked', { unchecked: true }), /works/);
  assert.equal(readsText(['budget', 'quota', 'spend', 'credit']), 'quota, credits, spend and budget');
});

test('every provider with a key starts with the field for it, and OpenCode Go has none', () => {
  for (const item of setupProviders) assert.equal(item.methods[0] === 'key', item.credentials.length > 0, item.id);
  assert.deepEqual(provider('opencode').methods, ['signin']);
  for (const id of ['amp', 'devin', 'factory-droid']) assert.deepEqual(provider(id).methods, ['key', 'signin']);
});

test('a key is checked, then saved, and then gone from the page', limit, async () => {
  const { store, calls, said } = await make();
  const form = new SetupForm(store, 'openrouter');
  assert.equal(form.draft.method, 'key');
  assert.equal(form.ready, false);
  paste(form, 'key', '  test-key-one\n');
  form.draft.name = 'Client work';
  assert.equal(await form.submit(), true);
  const body = { provider: 'openrouter', label: 'Client work', keys: { key: 'test-key-one' } };
  assert.deepEqual(calls, [['check', body], ['add', body]]);
  assert.deepEqual(store.keys.added, { provider: 'openrouter', name: 'OpenRouter · Client work', reads: 'quota, credits, spend and budget', checked: true });
  assert.equal(form.item, null);
  nowhere([form.draft, form.check, store.keys.added, said], 'test-key-one');
});

test('a refused or a too narrow key stands at the field, and stays in it', limit, async () => {
  for (const [kind, words] of [['key_rejected', /doesn’t accept this key/], ['no_permission', /can’t read/]]) {
    const { store, calls } = await make({ local: { check: async () => failed(kind, 'unauthorized') } });
    const form = new SetupForm(store, 'openrouter');
    paste(form, 'key', 'test-key-one');
    assert.equal(await form.submit(), false);
    assert.match(form.keyError('key'), words);
    assert.equal(form.again, false);
    assert.equal(form.draft.keys.key, 'test-key-one');
    assert.deepEqual(calls, []);
    nowhere(form.check, 'test-key-one');
    paste(form, 'key', 'test-key-two');
    assert.equal(form.keyError('key'), undefined);
  }
});

test('without an answer nothing is saved, until the person asks for that', limit, async () => {
  const { store, calls } = await make({ local: { check: async () => failed('timeout') } });
  const form = new SetupForm(store, 'openrouter');
  assert.equal(await form.keep(), false);
  paste(form, 'key', 'test-key-one');
  assert.equal(await form.submit(), false);
  assert.equal(form.again, true);
  assert.equal(form.keyError('key'), undefined);
  assert.deepEqual(calls, []);
  assert.equal(await form.keep(), true);
  assert.deepEqual(calls.map(([name]) => name), ['add']);
  assert.equal(store.keys.added.checked, false);
});

test('a locked key store keeps the key in the field, and one that is missing brings the form for a variable', limit, async () => {
  const locked = await make({ local: { add: async () => refused('key_store_locked') } });
  const form = new SetupForm(locked.store, 'openrouter');
  paste(form, 'key', 'test-key-one');
  assert.equal(await form.submit(), false);
  assert.match(form.check.text, /^Your key works, but it isn’t saved yet: your Mac’s Keychain is locked/);
  assert.equal(form.draft.keys.key, 'test-key-one');

  const gone = await make({ local: { add: async () => refused('key_store_unavailable') } });
  const other = new SetupForm(gone.store, 'openrouter');
  paste(other, 'key', 'test-key-one');
  assert.equal(await other.submit(), false);
  assert.equal(gone.store.keys.available, false);
  assert.equal(other.draft.method, 'env');
  nowhere(other.draft, 'test-key-one');
});

test('a computer without a key store offers variables only', limit, async () => {
  const { store } = await make({ keyStore: { ok: false, reason: 'unavailable', platform: 'linux' } });
  const form = new SetupForm(store, 'amp');
  assert.equal(form.draft.method, 'env');
  assert.deepEqual(form.methods, ['env', 'signin']);
  form.method('key');
  assert.equal(form.draft.method, 'env');
  const locked = await make({ keyStore: { ok: false, reason: 'locked', platform: 'mac' } });
  assert.equal(locked.store.keys.available, true);
});

test('a key leaves the page with its provider, its form and the page', limit, async () => {
  const { store } = await make();
  const form = new SetupForm(store, 'openrouter');
  for (const go of [() => form.choose('depot'), () => form.method('env'), () => form.leave()]) {
    form.choose('openrouter');
    paste(form, 'key', 'test-key-one');
    go();
    nowhere(form.draft, 'test-key-one');
  }
});

test('leaving during the check saves nothing', limit, async () => {
  let answer;
  const { store, calls } = await make({ local: { check: () => new Promise((resolve) => { answer = resolve; }) } });
  const form = new SetupForm(store, 'openrouter');
  paste(form, 'key', 'test-key-one');
  const saving = form.submit();
  await later();
  form.leave();
  answer(ok);
  assert.equal(await saving, false);
  assert.deepEqual(calls, []);
  assert.equal(form.busy, false);
});

test('one team fills the ID by itself, several ask for a choice, and none leaves the field', limit, async () => {
  const one = [{ id: 'team_one', name: 'Northwind' }];
  const two = [...one, { id: 'team_two', name: 'Studio' }];
  let teams = one;
  const asked = [];
  const { store, calls } = await make({ local: { teams: async (body) => { asked.push(body); return teams; } } });
  const form = new SetupForm(store, 'vercel');
  paste(form, 'team', 'test-key-one');
  assert.equal(form.ready, true);
  assert.equal(await form.submit(), true);
  assert.deepEqual(asked, [{ provider: 'vercel', keys: { team: 'test-key-one' } }]);
  assert.equal(calls[0][1].scope, 'team_one');

  teams = two;
  form.choose('vercel');
  paste(form, 'team', 'test-key-two');
  await form.lookUp();
  await form.lookUp();
  assert.equal(asked.length, 2);
  assert.equal(form.ready, false);
  form.draft.scope = 'team_two';
  form.reset();
  assert.equal(form.ready, true);
  paste(form, 'team', 'test-key-three');
  assert.deepEqual([form.teams, form.draft.scope], [[], '']);

  teams = null;
  await form.lookUp();
  assert.equal(form.ready, false);
  form.draft.scope = 'team_typed';
  assert.equal(form.ready, true);
});

test('the teams of an older token never replace those of a newer one', limit, async () => {
  const answers = [];
  const { store } = await make({ local: { teams: () => new Promise((resolve) => { answers.push(resolve); }) } });
  const form = new SetupForm(store, 'vercel');
  paste(form, 'team', 'test-key-one');
  const first = form.lookUp();
  paste(form, 'team', 'test-key-two');
  const second = form.lookUp();
  await later();
  answers[1]([{ id: 'team_new', name: 'New' }]);
  await second;
  answers[0]([{ id: 'team_old', name: 'Old' }]);
  await first;
  assert.equal(form.draft.scope, 'team_new');
});

test('an account says where its key is, and why it has none, without a word about variables', limit, async () => {
  const stored = { storedKeys: { org: { since: '2026-12-09' } } };
  const { store, state } = await make({ accounts: [account('a', 'depot')], profiles: [profile('a', 'depot', stored)] });
  const find = () => store.find('a');
  assert.equal(sourceText(find()), 'Key in your Mac’s Keychain');
  const read = async (errors, storedKeys = stored.storedKeys, rest = {}) => {
    state.accounts = [account('a', 'depot', { state: 'unauthorized', errors, ...rest })];
    state.profiles = [profile('a', 'depot', { storedKeys })];
    await store.refresh();
    assert.doesNotMatch(find().problem, /variable|restart/i);
    return find();
  };
  const removed = await read(lost('key_removed'), { org: { removed: true } });
  assert.deepEqual([removed.state, removed.problem, sourceText(removed)], ['key-missing', 'You removed its key. Paste one to read this account again.', 'No key']);
  const gone = await read(lost('key_gone'));
  assert.equal(gone.state, 'key-missing');
  assert.match(gone.problem, /no longer in your Mac’s Keychain/);
  const denied = await read(lost('key_store_refused'));
  assert.match(denied.problem, /didn’t let Subset use the Keychain/);
  assert.equal(needsKey(denied), false);
  const late = await read([{ code: 'key_rejected', kind: 'key_rejected', message: 'Depot refused the key. Check the key and replace it here.' }]);
  assert.deepEqual([late.state, late.problem], ['key-refused', 'Depot no longer accepts this key. Paste a new one.']);
});

test('a locked key store is said once: these accounts need no look and keep their values', limit, async () => {
  const measures = [{ id: 'credit', type: 'credit', label: 'Credits', basis: 'reported', amount: 5, unit: 'USD', expiresAt: null, expiryCovers: null }];
  const { store } = await make({ accounts: [account('a', 'openrouter', { state: 'unauthorized', errors: lost('key_store_locked'), measures })],
    profiles: [profile('a', 'openrouter', { storedKeys: { key: { since: '2026-12-09' } } })] });
  const item = store.find('a');
  assert.equal(item.state, 'key-locked');
  assert.equal(STATE['key-locked'].label, 'Keychain locked');
  assert.equal(item.credits[0].amount, 5);
  assert.equal(store.keys.lockedCount, 1);
  assert.deepEqual(totals(store.accounts).attention, []);
});

test('a new key replaces the old one only when it is saved', limit, async () => {
  let answer = { saved: false, check: failed('key_rejected', 'unauthorized') };
  const sent = [];
  const { store, said } = await make({ accounts: [account('a', 'depot')], profiles: [profile('a', 'depot', { storedKeys: { org: { since: '2026-12-09' } } })],
    local: { setKeys: async (...args) => { sent.push(args); return answer; } } });
  const item = store.find('a');
  assert.equal((await store.keys.setKeys(item, { org: 'test-key-one' })).fail, 'refused');
  assert.deepEqual(said, []);
  answer = { saved: true, check: ok };
  assert.equal(await store.keys.setKeys(item, { org: 'test-key-two' }), null);
  assert.deepEqual(said, ['New key saved. Depot · Northwind uses it now.']);
  assert.deepEqual(sent.map(([id]) => id), ['a', 'a']);
  assert.equal(store.actionBusy, false);
  // Saved, though the old key is still there: said once, and never as a failed change.
  const setKeys = store.client.local.setKeys;
  store.client.local.setKeys = async () => refused('key_left');
  assert.equal(await store.keys.setKeys(item, { org: 'test-key-two' }), null);
  assert.deepEqual(said.splice(1), ['Made up.']);
  store.client.local.setKeys = setKeys;
  store.actionBusy = true;
  assert.equal((await store.keys.setKeys(item, { org: 'test-key-two' })).fail, 'other');
  assert.equal(sent.length, 2);
});

test('a team ID goes along with a new token only when there is one', limit, async () => {
  const { store, calls } = await make({ accounts: [account('a', 'vercel-ai-gateway')], profiles: [profile('a', 'vercel-ai-gateway', { storedKeys: { gateway: { since: '2026-12-09' } } })] });
  assert.equal(await store.keys.setKeys(store.find('a'), { team: 'test-key-one' }, 'team_example'), null);
  assert.equal(await store.keys.setKeys(store.find('a'), { gateway: 'test-key-two' }), null);
  assert.deepEqual(calls.map(([, , keys, , scope]) => [keys, scope]), [[{ team: 'test-key-one' }, 'team_example'], [{ gateway: 'test-key-two' }, undefined]]);
});

test('an unavailable store prevents a team token check without blaming the token', limit, async () => {
  const { store } = await make({ accounts: [account('a', 'vercel-ai-gateway')],
    profiles: [profile('a', 'vercel-ai-gateway', { storedKeys: { gateway: { since: '2026-12-09' } } })],
    local: { setKeys: async () => ({ saved: false, check: { state: 'unauthorized', gives: [], errors: lost('key_store_unavailable') } }) } });
  const stop = await store.keys.setKeys(store.find('a'), { team: 'test-key-one' }, 'team_example');
  assert.deepEqual([stop.fail, store.keys.available], ['nowhere', false]);
});

test('a gateway key that the store does not give is not told as a token that Vercel refused', limit, async () => {
  let errors;
  const { store } = await make({ accounts: [account('a', 'vercel-ai-gateway')],
    profiles: [profile('a', 'vercel-ai-gateway', { storedKeys: { gateway: { since: '2026-12-09' } } })],
    local: { setKeys: async () => ({ saved: false, check: { state: 'unauthorized', gives: [], errors } }) } });
  const item = store.find('a');
  for (const [code, fail, says] of [['locked', 'locked', /^Your key isn’t saved yet: your Mac’s Keychain is locked/],
    ['refused', 'denied', /^Your key isn’t saved yet: your Mac didn’t let Subset use the Keychain/],
    ['failed', 'unsaved', /^Your key isn’t saved yet\. Your Mac’s Keychain may be locked/]]) {
    errors = lost(`key_store_${code}`);
    const stop = await store.keys.setKeys(item, { team: 'test-key-one' }, 'team_example');
    assert.equal(stop.fail, fail, code);
    assert.match(stopText(provider(item.provider), stop, store.keys.words), says);
    assert.equal(store.keys.available, true);
  }
  // When the provider did refuse a key, that is still what the person hears.
  errors = [...failed('key_rejected').errors, ...lost('key_store_locked')];
  assert.equal((await store.keys.setKeys(item, { gateway: 'test-key-one' })).fail, 'refused');
});

test('the key-store message claims a key works only when saving without a new Team ID', limit, async () => {
  const { store } = await make({ accounts: [account('a', 'vercel-ai-gateway')],
    profiles: [profile('a', 'vercel-ai-gateway', { storedKeys: { gateway: { since: '2026-12-09' } } })],
    local: { setKeys: async () => refused('key_store_locked') } });
  const item = store.find('a');
  const message = (stop) => stopText(provider(item.provider), stop, store.keys.words);
  const help = 'your Mac’s Keychain is locked, or a window of your Mac is still waiting for you. Answer or close that window, try again, and enter your Mac password when it asks.';
  const replaced = await store.keys.setKeys(item, { gateway: 'test-key-one' });
  assert.equal(message(replaced), `Your key works, but it isn’t saved yet: ${help}`);
  const scoped = await store.keys.setKeys(item, { team: 'test-key-two' }, 'team_example');
  assert.equal(message(scoped), `Your key isn’t saved yet: ${help}`);
});

test('a refused variable is not copied, and the account counts as refused until a later read works', limit, async () => {
  const profiles = [profile('a', 'instabox', { credentials: { key: 'INSTABOX_STUDIO_KEY' } })];
  let answer = { saved: false, check: failed('key_rejected', 'unauthorized') };
  const { store, state, said } = await make({ accounts: [account('a', 'instabox')], profiles, local: { setKeys: async () => answer } });
  assert.equal(store.find('a').state, 'ok');
  assert.equal((await store.keys.copyKeys(store.find('a'))).fail, 'refused');
  assert.deepEqual([store.find('a').state, store.find('a').problem], ['key-refused', 'Instabox no longer accepts this key, so it wasn’t copied. Paste a new one.']);
  state.accounts = [account('a', 'instabox', { observedAt: new Date(Date.now() + 1000).toISOString() })];
  await later();
  await store.refresh();
  assert.equal(store.find('a').state, 'ok');
  answer = { saved: false, check: failed('timeout') };
  assert.match((await store.keys.copyKeys(store.find('a'))).text, /still uses the variable/);
  answer = { saved: true, check: ok };
  assert.equal(await store.keys.copyKeys(store.find('a')), null);
  assert.deepEqual(said, ['Key copied to your Mac’s Keychain.']);
  here.refused.clear();
});

test('removing a key says where from, and a failure says so', limit, async () => {
  const { store, calls, said } = await make({ accounts: [account('a', 'depot')], profiles: [profile('a', 'depot', { storedKeys: { org: {} } })] });
  assert.equal(await store.keys.removeKeys(store.find('a')), '');
  assert.deepEqual([calls, said], [[['removeKeys', 'a']], ['Key removed from your Mac’s Keychain.']]);
  store.client.local.removeKeys = async () => refused('key_store_failed');
  assert.equal(await store.keys.removeKeys(store.find('a')), 'Made up.');
  assert.equal(said.length, 1);
});

test('the agent’s view has no keys to load or change', limit, async () => {
  const store = new UsageStore({ status: async () => {} });
  await store.keys.load();
  assert.equal(store.keys.keyStore, null);
  assert.equal((await store.keys.setKeys({ provider: 'depot' }, { org: 'test-key-one' })).fail, 'other');
});
