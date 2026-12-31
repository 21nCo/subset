import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachFirstName, createHosts, isOwnLink, removesWorker } from '../src/plain-name.mjs';

const names = ['first', 'second'];
/** Asks for the names while `answers` stands for Devroll: per name what its attach() answers, or an Error it throws. */
async function ask(answers, { ready = true, ...options } = {}) {
  const calls = [];
  const load = async () => ({
    ensurePlainNames: async ({ app }) => { calls.push(`setup ${app}`); return { ready }; },
    attach: async ({ name }) => { calls.push(name); const answer = await answers[name]; if (answer instanceof Error) throw answer; return answer; },
  });
  return { calls, answer: await attachFirstName({ names, port: 4174, signal: new AbortController().signal, interactive: false, load, ...options }) };
}
const works = (name) => ({ url: `https://${name}.localhost`, urls: [`https://${name}.localhost`], settingsAccess: 'owner', release: async () => {} });
const fails = (name, why, code) => ({ url: `http://${name}.localhost:4174`, urls: [`http://${name}.localhost:4174`], fallback: true, reason: `${name}.localhost is not available: ${why}`, ...(code ? { code } : {}), release: async () => {} });

test('the first name is used when it is free, and no other one is asked for', async () => {
  const { answer, calls } = await ask({ first: works('first') });
  assert.deepEqual(calls, ['setup first', 'first']);
  assert.equal(answer.url, 'https://first.localhost');
  assert.equal(answer.reason, undefined);
  assert.equal(answer.settingsAccess, 'owner');
  assert.deepEqual(answer.held, []);
});

test('the next name is used only when another program holds the one before', async () => {
  for (const held of [fails('first', 'someone', 'DEVFN_LOCAL_NAME_HELD'), fails('first', 'first.localhost is held by attach process pid 42.')]) {
    const { answer, calls } = await ask({ first: held, second: works('second') });
    assert.deepEqual(calls, ['setup first', 'first', 'second']);
    assert.equal(answer.url, 'https://second.localhost');
    assert.equal(answer.reason, 'https://first.localhost is held by another program.');
    assert.deepEqual(answer.held, ['first']);
  }
  // Another failure, also one whose text speaks of holding, asks for no second name.
  for (const other of [fails('first', 'the port is held by nobody', 'DEVFN_ROUTE_UNHEALTHY'), fails('first', 'the proxy broke'), { ...fails('first', ''), reason: 'Plain names are not set up.' }]) {
    const { answer, calls } = await ask({ first: other });
    assert.deepEqual(calls, ['setup first', 'first']);
    assert.equal(answer.url, 'http://first.localhost:4174');
    assert.equal(answer.reason, other.reason);
    assert.deepEqual(answer.held, []);
  }
});

test('without a free name or without Devroll the address is 127.0.0.1, and it can be released', async () => {
  const held = (name) => fails(name, 'someone', 'DEVFN_LOCAL_NAME_HELD');
  const both = (await ask({ first: held('first'), second: held('second') })).answer;
  assert.equal(both.reason, 'https://first.localhost is held by another program. https://second.localhost is held by another program.');
  assert.deepEqual(both.held, names);
  const broken = (await ask({ first: new Error('the proxy broke\nat a line') })).answer;
  assert.equal(broken.reason, 'https://first.localhost is not available: the proxy broke');
  const later = (await ask({ first: held('first'), second: new Error('the proxy broke') })).answer;
  assert.equal(later.reason, 'https://first.localhost is held by another program. https://second.localhost is not available: the proxy broke');
  assert.deepEqual(later.held, ['first']);
  const missing = (await ask({}, { load: async () => { throw new Error('not installed'); } })).answer;
  const port80 = (await ask({ first: works('first') }, { port: 80 }));
  assert.deepEqual(port80.calls, []);
  for (const answer of [both, broken, later, missing]) {
    assert.equal(answer.url, 'http://127.0.0.1:4174');
    assert.deepEqual(answer.urls, []);
    await answer.release();
  }
});

test('one limit covers every name, and a name that comes too late is given back', async (t) => {
  const limit = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms) => { assert.equal(ms, 20_000); return limit.signal; });
  let give;
  let released = 0;
  const asked = ask({ first: fails('first', 'someone', 'DEVFN_LOCAL_NAME_HELD'), second: new Promise((resolve) => { give = resolve; }) });
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  limit.abort();
  const { answer } = await asked;
  assert.equal(answer.url, 'http://127.0.0.1:4174');
  assert.equal(answer.reason, 'https://first.localhost is held by another program. https://second.localhost is not available: Devroll did not answer within 20 seconds');
  const release = answer.release();
  give({ ...works('second'), release: async () => { released++; } });
  await release;
  assert.equal(released, 1);
});

test('a command of Devroll in the reason works as it is typed', async () => {
  const reasonOf = async (reason) => (await attachFirstName({ names: ['first'], port: 4174, signal: new AbortController().signal, interactive: false,
    load: async () => ({ ensurePlainNames: async () => ({}), attach: async () => ({ url: 'http://127.0.0.1:4174', urls: [], fallback: true, reason, release: async () => {} }) }) })).reason;
  assert.equal(await reasonOf('Names are off, run: devroll dev setup'), 'Names are off, run: npx devroll dev setup');
  assert.equal(await reasonOf('Run: npx devroll dev proxy restart'), 'Run: npx devroll dev proxy restart');
  assert.equal(await reasonOf('Something of devroll dev attach process pid 7'), 'Something of devroll dev attach process pid 7');
});

test('a plain name is the page\'s only once it is added, each host with its own origin', () => {
  const hosts = createHosts(4174);
  assert.equal(hosts.originOf('127.0.0.1:4174'), 'http://127.0.0.1:4174');
  assert.equal(hosts.originOf('localhost:4174'), 'http://localhost:4174');
  for (const host of [undefined, '', 'first.localhost', 'localhost', '127.0.0.1:4175', 'constructor']) assert.equal(hosts.originOf(host), undefined);
  hosts.add('https://first.localhost');
  hosts.add('https://first.localhost:8443');
  assert.equal(hosts.originOf('first.localhost'), 'https://first.localhost');
  assert.equal(hosts.originOf('first.localhost:8443'), 'https://first.localhost:8443');
  for (const host of ['first.localhost:4174', 'second.localhost', 'a.first.localhost']) assert.equal(hosts.originOf(host), undefined);
});

test('only a link to the program\'s own page counts as one', () => {
  for (const link of ['http://127.0.0.1:4174/#session=abc-_1', 'http://127.0.0.1:80/#session=abc', 'https://first.localhost/#session=abc', 'https://second.localhost:8443/#session=abc']) assert.equal(isOwnLink(link, names), true, link);
  for (const link of [undefined, null, '', 'https://third.localhost/#session=abc', 'http://first.localhost:4174/#session=abc', 'http://127.0.0.1/#session=abc', 'http://127.0.0.1:99999/#session=abc', 'https://127.0.0.1:4174/#session=abc',
    'https://first.localhost.example/#session=abc', 'https://a@first.localhost/#session=abc', 'https://first.localhost/x#session=abc', 'https://first.localhost/#session=', 'https://first.localhost/#session=a b', 'file:///#session=abc']) assert.equal(isOwnLink(link, names), false, String(link));
});

test('only a question for a service worker is answered with the header that clears the site', () => {
  const ask = (headers) => {
    const sent = [];
    const answered = removesWorker({ headers }, { writeHead: (...head) => sent.push(...head), end: (text) => sent.push(text) });
    return { answered, sent };
  };
  assert.deepEqual(ask({ host: 'first.localhost' }), { answered: false, sent: [] });
  for (const value of ['script', '']) {
    const { answered, sent: [status, headers] } = ask({ 'service-worker': value });
    assert.deepEqual([answered, status, headers['Clear-Site-Data'], headers['Cache-Control']], [true, 404, '"storage"', 'no-store']);
  }
});
