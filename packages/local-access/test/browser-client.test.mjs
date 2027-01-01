import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const source = await readFile(new URL('../src/browser-client.ts', import.meta.url), 'utf8');
const { browserClient } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`);

const LINK = '#session=test-nonce';
const failure = (code, name = 'Error') => Object.assign(new Error('Failed.'), { name, ...(code ? { code } : {}) });
const unanswered = () => Promise.reject(failure('stopped'));
const request = { id: 'one', number: '0412', secret: 'test-secret', state: 'waiting' };

function put(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else delete globalThis[name]; });
}

/** A signal's own timer does not keep this process running. */
function stayUp(t) {
  const waiting = setInterval(() => {}, 1_000);
  t.after(() => clearInterval(waiting));
}

/** A tab with the link in its address. `answer` is the transport; each call and the address during it are kept. */
function tab(t, answer, locks) {
  const location = { hash: LINK, pathname: '/board', search: '?local' };
  put(t, 'location', location);
  put(t, 'history', { replaceState(_state, _title, url) {
    assert.ok(url.startsWith('/board?local'), url);
    location.hash = url.slice('/board?local'.length);
  } });
  put(t, 'navigator', { locks });
  const calls = [];
  const kept = [];
  const client = browserClient(async (path, method, body, _more, _allow, signal) => {
    calls.push({ path, body, hash: location.hash, signal });
    return answer(calls.length, signal);
  }, (session) => kept.push(session), (id) => id);
  return { location, calls, kept, client };
}

test('the link leaves the address before it is sent, and its answer brings the key', async (t) => {
  const { location, calls, kept, client } = tab(t, () => ({ session: 'test-key' }));
  assert.equal(await client.startSession(), true);
  assert.equal(location.hash, '');
  assert.deepEqual(kept, ['test-key']);
  assert.deepEqual(calls.map(({ path, body, hash }) => ({ path, body, hash })), [{ path: 'session', body: { nonce: 'test-nonce' }, hash: '' }]);
  assert.equal(await client.startSession(), false);
});

test('the address stays without the link after an exchange that failed, with or without an answer', async (t) => {
  for (const cause of [failure('stopped'), failure(undefined, 'TimeoutError'), failure('no_session'), failure(), failure('key_store_locked'), failure(503)]) {
    const { location, calls, kept, client } = tab(t, () => Promise.reject(cause));
    assert.equal(await client.startSession(), true);
    assert.equal(location.hash, '', `${cause.name} ${cause.code}`);
    assert.equal(await client.startSession(), false);
    assert.equal(calls.length, 1);
    assert.deepEqual(kept, []);
  }
});

test('a page that cancels the exchange keeps no session, and its address no link', async (t) => {
  const controller = new AbortController();
  const failed = tab(t, () => { controller.abort(); return unanswered(); });
  await failed.client.startSession(controller.signal);
  assert.equal(failed.calls[0].signal, controller.signal);
  assert.equal(failed.location.hash, '');
  const other = new AbortController();
  const answered = tab(t, () => { other.abort(); return { session: 'test-key' }; });
  await answered.client.startSession(other.signal);
  assert.equal(answered.location.hash, '');
  assert.deepEqual(answered.kept, []);
});

test('a failed exchange leaves the address the page has gone on to', async (t) => {
  const { location, client } = tab(t, () => { location.hash = '#/coding'; return unanswered(); });
  await client.startSession();
  assert.equal(location.hash, '#/coding');
});

/** The browser's lock: one holder, the others in line, and a wait that its signal ends. */
function oneLock() {
  let last = Promise.resolve();
  return { names: [], request(name, { signal }, run) {
    this.names.push(name);
    const before = last;
    const turn = Promise.race([before, new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); })]);
    const result = turn.then(run);
    last = Promise.allSettled([before, result]);
    return result;
  } };
}

test('the exchange of a link and the answer to a request take turns, and each keeps its key within its turn', async (t) => {
  const locks = oneLock();
  const first = Promise.withResolvers();
  const { calls, kept, client } = tab(t, (count) => (count === 1 ? first.promise : { state: 'yes', session: 'test-second' }), locks);
  const both = [client.startSession(), client.browserAnswer(request)];
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(calls.map(({ path }) => path), ['session']);
  first.resolve({ session: 'test-first' });
  assert.deepEqual(await Promise.all(both), [true, { state: 'yes' }]);
  assert.deepEqual(kept, ['test-first', 'test-second']);
  assert.equal(new Set(locks.names).size, 1);
});

test('a tab whose turn does not come goes on by itself after a while', { timeout: 10_000 }, async (t) => {
  // As a tab that sleeps, or whose own request is never answered.
  const asleep = { request: (_name, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }) };
  stayUp(t);
  const { kept, client } = tab(t, () => ({ session: 'test-key' }), asleep);
  const started = performance.now();
  assert.equal(await client.startSession(), true);
  assert.deepEqual(kept, ['test-key']);
  // Before the Timer board's first deadline, which would cancel the exchange.
  assert.ok(performance.now() - started < 4_500);
});

test('the answer to a request counts however late it comes', { timeout: 20_000 }, async (t) => {
  // As fetch, which ends with its signal when it has one.
  const late = (_count, signal) => new Promise((resolve, reject) => {
    setTimeout(() => resolve({ state: 'yes', session: 'test-key' }), 11_000);
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
  const { kept, client } = tab(t, late, oneLock());
  assert.deepEqual(await client.browserAnswer(request), { state: 'yes' });
  assert.deepEqual(kept, ['test-key']);
});

test('a request that never gets its answer keeps its turn, and each other tab goes on after a while', { timeout: 10_000 }, async (t) => {
  stayUp(t);
  const { calls, kept, client } = tab(t, (count) => (count === 1 ? new Promise(() => {}) : { state: 'yes', session: `test-${count}` }), oneLock());
  let ended = false;
  client.browserAnswer(request).finally(() => { ended = true; }).catch(() => {});
  const started = performance.now();
  assert.deepEqual(await Promise.all([client.startSession(), client.browserAnswer(request)]), [true, { state: 'yes' }]);
  assert.ok(performance.now() - started < 4_500);
  assert.deepEqual([calls.length, kept.toSorted(), ended], [3, ['test-2', 'test-3'], false]);
});

test('the page hears when its link is sent, after the wait for its turn', { timeout: 10_000 }, async (t) => {
  const locks = oneLock();
  const before = Promise.withResolvers();
  const { calls, client } = tab(t, (count) => (count === 1 ? before.promise : { session: 'test-key' }), locks);
  const answer = client.browserAnswer(request);
  const heard = [];
  const opening = client.startSession(undefined, () => heard.push(calls.length));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(heard, []);
  before.resolve({ state: 'waiting' });
  await Promise.all([answer, opening]);
  assert.deepEqual([heard, calls.length], [[1], 2]);
});

test('a browser without locks, or one that refuses them, exchanges as it is', async (t) => {
  for (const locks of [undefined, { request: () => Promise.reject(failure(undefined, 'SecurityError')) }]) {
    const { calls, kept, client } = tab(t, () => ({ state: 'yes', session: 'test-key' }), locks);
    await client.startSession();
    assert.deepEqual(await client.browserAnswer(request), { state: 'yes' });
    assert.deepEqual(kept, ['test-key', 'test-key']);
    assert.equal(calls.length, 2);
  }
});

test('a failed exchange is not sent a second time without the lock', async (t) => {
  const { calls, client } = tab(t, unanswered, oneLock());
  await client.startSession();
  await assert.rejects(client.browserAnswer(request), { code: 'stopped' });
  assert.equal(calls.length, 2);
});
