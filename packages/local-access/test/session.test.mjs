import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createSession } from '../src/session.mjs';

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
