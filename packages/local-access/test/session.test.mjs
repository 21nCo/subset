import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as send } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createSession, readJson } from '../src/session.mjs';

const origin = 'http://127.0.0.1:4174';
const soon = () => new Promise((resolve) => { setImmediate(resolve); });

test('a second tab that is allowed after the first stays the same browser, with the same cookie', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'local-access-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const session = createSession({ directory, file: join(directory, 'browsers.json'), pagePrefix: 'open-', product: 'Test', cookie: 'test_page', sentence: '', confirm: async () => 'yes' });
  t.after(() => session.requests.close());
  let cookie;
  let key;
  async function call(path, method, more = {}) {
    const request = Object.assign(Readable.from(method === 'POST' ? [Buffer.from('{}')] : []), { method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'x-subset-session': key } : {}), ...more } });
    let set = null;
    let body;
    const response = { setHeader: (name, value) => { set = value; } };
    await session.handle(request, response, { path, origin, ownOrigin: origin, https: false }, { port: 4174, json: (_response, _status, value) => { body = value; } });
    return { set, body };
  }
  const ask = async () => { const { body } = await call('/api/browser-request', 'POST'); await soon(); return body; };
  const collect = ({ id, secret }) => call(`/api/browser-request/${id}`, 'GET', { 'x-subset-browser-request': secret });

  const tabs = [await ask(), await ask(), await ask()];
  await soon();
  const first = await collect(tabs[0]);
  assert.equal(first.body.state, 'yes');
  cookie = first.set.split(';')[0];
  key = first.body.session;

  const second = await collect(tabs[1]);
  assert.deepEqual(second, { set: null, body: { state: 'yes', session: key } });
  assert.equal(session.browsers.list().length, 1);

  // Without the page key it is not known to be the one that is allowed.
  key = undefined;
  const third = await collect(tabs[2]);
  assert.ok(third.set && third.body.session);
  assert.equal(session.browsers.list().length, 2);
});

test('a body above 8 KiB gets its answer on a connection that goes on', { timeout: 20_000 }, async (t) => {
  const server = createServer(async (request, response) => {
    const answer = await readJson(request).then((value) => [200, value.text.length], (error) => [400, error.message]);
    response.writeHead(answer[0]).end(JSON.stringify(answer[1]));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const headers = { 'content-type': 'application/json' };
  /** A body of this size, in one piece or with a pause in the middle. */
  const post = async (size, pause) => {
    const text = JSON.stringify({ text: 'x'.repeat(size - 11) });
    assert.equal(text.length, size);
    const outgoing = send({ host: '127.0.0.1', port: server.address().port, method: 'POST', headers: { ...headers, 'content-length': size }, signal: AbortSignal.timeout(3_000) });
    const answered = once(outgoing, 'response');
    void answered.catch(() => {});
    if (pause) {
      outgoing.write(text.slice(0, size - 10));
      await new Promise((resolve) => setTimeout(resolve, 50));
      outgoing.end(text.slice(size - 10));
    } else outgoing.end(text);
    const [response] = await answered;
    let body = '';
    for await (const chunk of response) body += chunk;
    return [response.statusCode, JSON.parse(body), response.headers.connection];
  };
  assert.deepEqual(await post(8192), [200, 8181, 'keep-alive']);
  for (const [size, pause] of [[8193, false], [8193 + 10, true], [300_000, false], [2_000_000, false], [2_000_000, true]]) {
    assert.deepEqual(await post(size, pause), [400, 'Request is too large.', 'keep-alive'], `${size} bytes${pause ? ' in two pieces' : ''}`);
  }
});
