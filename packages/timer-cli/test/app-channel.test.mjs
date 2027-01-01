import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { freePort } from '../../../scripts/fixtures/serve-on-free-port.mjs';
import { createAppChannel } from '../src/app-channel.mjs';
import { createClient } from '../src/daemon/index.mjs';
import { PACKAGE_ROOT, refuseSpawn, runCli } from './cli/helpers.mjs';
import { eventually, startTestDaemon, tempDataDir, within } from './daemon/helpers.mjs';

/** The app's end of the two pipes: what the server wrote, as objects, and a way to write to it. */
function appEnd() {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  let rest = '';
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop();
    lines.push(...parts.map((line) => JSON.parse(line)));
  });
  return { input, output, lines, write: (message) => input.write(typeof message === 'string' ? message : `${JSON.stringify(message)}\n`) };
}

const ASKED = { product: 'Subset Timer', sentence: 'It can then see your timers and change them.', name: 'Safari', number: '0412' };

/** One question put to the app, and the window it was asked to show. */
async function asking(signal) {
  const app = appEnd();
  const channel = createAppChannel({ ...app, onOpen: () => {} });
  let answer;
  const done = channel.confirm({ ...ASKED, signal }).then((value) => { answer = value; });
  await eventually(() => app.lines.length === 1);
  return { ...app, channel, done, id: app.lines[0].confirm.id, get answer() { return answer; } };
}

test('the app shows the words and the code of the page, and its Allow lets the browser in', async () => {
  const asked = await asking();
  const { id, ...text } = asked.lines[0].confirm;
  assert.deepEqual(text, {
    question: 'Allow Safari to open Subset Timer?',
    message: 'Safari shows the code 0412. Allow it only if you asked for this and see the same code there. It can then see your timers and change them.'
  });
  asked.write({ answer: 'yes', id });
  await asked.done;
  assert.equal(asked.answer, 'yes');
  // The answer is final: a second one changes nothing.
  asked.write({ answer: 'no', id });
  assert.deepEqual(asked.lines.length, 1);
});

test('every answer but a clear yes is not an Allow', async () => {
  for (const [answer, expected] of [['no', 'no'], ['late', 'late'], ['YES', 'no'], [true, 'no'], [['yes'], 'no'], [undefined, 'no'], [null, 'no'], [{}, 'no']]) {
    const asked = await asking();
    asked.write({ answer, id: asked.id });
    await asked.done;
    assert.equal(asked.answer, expected, JSON.stringify(answer));
  }
});

test('broken lines and answers to another window decide nothing, and the app going away is a no', async () => {
  const asked = await asking();
  for (const line of ['yes\n', '{"answer":"yes"\n', '\n', 'null\n', '"yes"\n', '[]\n', '{"answer":"yes"}\n', '{"answer":"yes","id":"another"}\n', `{"answer":"yes","id":["${asked.id}"]}\n`]) asked.write(line);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked.answer, undefined);
  // An answer cut off by the end of the app is none.
  asked.write(`{"answer":"yes","id":"${asked.id}"}`);
  asked.input.end();
  await within(asked.done, 2_000, 'the answer');
  assert.equal(asked.answer, 'no');
  await asked.channel.gone;
  assert.equal(await asked.channel.confirm(ASKED), 'no');
  assert.equal(asked.lines.length, 1);
});

test('a yes after the time is over is a no, and the app is told to take the window away', async () => {
  const controller = new AbortController();
  const asked = await asking(controller.signal);
  controller.abort();
  asked.write({ answer: 'yes', id: asked.id });
  await asked.done;
  assert.equal(asked.answer, 'no');
  await eventually(() => asked.lines.length === 2);
  assert.deepEqual(asked.lines[1], { withdraw: asked.id });
  // Given up before it was asked: no window at all.
  assert.equal(await asked.channel.confirm({ ...ASKED, signal: controller.signal }), 'no');
  assert.equal(await asked.channel.confirm({ ...ASKED, number: '12"' }), 'no');
  assert.equal(asked.lines.length, 2);
});

test('an app that cannot be written to, or that sends no end of a line, has gone', async () => {
  const broken = await asking();
  broken.output.destroy(new Error('EPIPE'));
  await within(broken.done, 2_000, 'the answer');
  assert.equal(broken.answer, 'no');
  const endless = await asking();
  endless.write('x'.repeat(5_000));
  await within(endless.done, 2_000, 'the answer');
  assert.equal(endless.answer, 'no');
});

/** A request as the board's page sends it. */
function page(port, { method = 'POST', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: '127.0.0.1', port, method, path, agent: false,
      headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-subset-request': '1', 'content-type': 'application/json', ...headers } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, json: JSON.parse(text) }));
    });
    outgoing.on('error', reject);
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const nonceOf = (url) => /^http:\/\/127\.0\.0\.1:\d+\/#session=([\w-]{43})$/.exec(url)[1];

/** `serve --app-channel` with a test daemon or the given client, and the app's end of its pipes. */
async function served(t, client) {
  client ??= createClient({ dataDir: (await startTestDaemon(t)).dataDir, spawn: refuseSpawn });
  const app = appEnd();
  const port = await freePort();
  const running = runCli(['serve', '--json', '--app-channel', '--port', String(port)], {
    client, appPipes: app, untilStopped: () => new Promise(() => {}),
    openUrl: () => assert.fail('the app opens the browser')
  });
  t.after(async () => { app.input.end(); await running; });
  return { ...app, port, running };
}

test('each Open Board gets a link of its own that works once, and an allowed browser stays the one it is', async (t) => {
  const app = await served(t);
  // Asked before the board has its address: answered once it has one.
  app.write({ open: true });
  await eventually(() => app.lines.length === 2);
  assert.deepEqual(app.lines[0], { ready: true, port: app.port, address: `http://127.0.0.1:${app.port}` });
  for (const count of [3, 4]) {
    app.write({ open: true });
    await eventually(() => app.lines.length === count);
  }
  const nonces = app.lines.slice(1).map(({ url }) => nonceOf(url));
  assert.equal(new Set(nonces).size, 3);
  const post = (nonce, headers) => page(app.port, { path: '/api/session', body: { nonce }, headers });
  const first = await post(nonces[0]);
  assert.equal(first.status, 200);
  const cookie = first.headers['set-cookie'][0].split(';')[0];
  const again = await post(nonces[1], { cookie, 'x-subset-session': first.json.session });
  assert.equal(again.json.session, first.json.session);
  assert.equal(again.headers['set-cookie'], undefined);
  // Another browser has its own session, and a used link is used up.
  const other = await post(nonces[2]);
  assert.equal(other.status, 200);
  for (const { json } of [first, other]) assert.match(json.session, /^[\w-]{43}$/);
  assert.notEqual(other.json.session, first.json.session);
  for (const nonce of nonces) assert.equal((await post(nonce)).status, 401);
});

test('only the app\'s Allow lets a browser in; a refusal does not, and the server stops with the app', async (t) => {
  const app = await served(t);
  await eventually(() => app.lines.length === 1);
  const ask = async (answer) => {
    const before = app.lines.length;
    const asked = (await page(app.port, { path: '/api/browser-request', body: {} })).json;
    await eventually(() => app.lines.length > before && app.lines.at(-1).confirm);
    const { id, message } = app.lines.at(-1).confirm;
    assert.ok(message.includes(` the code ${asked.number}.`));
    const state = () => page(app.port, { method: 'GET', path: `/api/browser-request/${asked.id}`, headers: { 'x-subset-browser-request': asked.secret } });
    assert.equal((await state()).json.state, 'waiting');
    app.write({ answer, id });
    let reply;
    do reply = (await state()).json; while (reply.state === 'waiting');
    return reply;
  };
  const refused = await ask('no');
  assert.deepEqual(refused, { state: 'no' });
  assert.equal((await ask('yes')).state, 'yes');
  app.input.end();
  const result = await within(app.running, 5_000, 'the server to stop');
  assert.equal(result.code, 0, result.stderr);
  await assert.rejects(page(app.port, { path: '/api/browser-request', body: {} }), { code: 'ECONNREFUSED' });
});

test('a browser the app allowed and that was removed while the daemon starts never reaches it', async (t) => {
  const dataDir = tempDataDir(t);
  const starting = Promise.withResolvers();
  const app = await served(t, createClient({ dataDir, spawn() { starting.resolve(); return { on() {}, unref() {} }; } }));
  app.write({ open: true });
  await eventually(() => app.lines.length === 2);
  const enter = ({ headers, json }) => ({ cookie: headers['set-cookie'][0].split(';')[0], 'x-subset-session': json.session });
  const owner = enter(await page(app.port, { path: '/api/session', body: { nonce: nonceOf(app.lines[1].url) } }));
  const asked = (await page(app.port, { path: '/api/browser-request', body: {} })).json;
  await eventually(() => app.lines.length === 3);
  app.write({ answer: 'yes', id: app.lines[2].confirm.id });
  let reply;
  do reply = await page(app.port, { method: 'GET', path: `/api/browser-request/${asked.id}`, headers: { 'x-subset-browser-request': asked.secret } });
  while (reply.json.state === 'waiting');
  assert.equal(reply.json.state, 'yes');
  const guest = enter(reply);
  const { id } = (await page(app.port, { method: 'GET', path: '/api/browsers', headers: guest })).json.browsers.find(({ current }) => current);

  // The change goes alone, so the daemon startup is its own: its body was read while the browser was still allowed.
  const change = page(app.port, { path: '/api/ops/start', headers: guest, body: { timer: { kind: 'stopwatch', name: 'Waiting timer' } } });
  void change.catch(() => {}); // Stopping the server also settles these if an earlier assertion fails.
  await within(starting.promise, 5_000, 'the daemon startup attempt');
  const pending = Promise.all([change, ...['/api/timers', '/api/presets', '/api/events'].map((path) => page(app.port, { method: 'GET', path, headers: guest }))]);
  void pending.catch(() => {});
  assert.deepEqual((await page(app.port, { method: 'DELETE', path: `/api/browsers/${id}`, headers: owner })).json.removed, [id]);

  const daemon = await startTestDaemon(t, { dataDir });
  assert.deepEqual((await within(pending, 10_000, 'the waiting requests')).map(({ status }) => status), [401, 401, 401, 401]);
  assert.deepEqual((await daemon.call('GET', '/v1/timers')).body.structuredContent.timers, []);
});

test('the built CLI stops when the app that started it is gone, and writes no link by itself', async (t) => {
  const dataDir = tempDataDir(t);
  const child = spawn(process.execPath, [join(PACKAGE_ROOT, 'dist/cli.mjs'), 'serve', '--json', '--app-channel', '--port', String(await freePort())], {
    env: { PATH: process.env.PATH, HOME: dataDir, XDG_DATA_HOME: dataDir, XDG_STATE_HOME: dataDir, SUBSET_TIMER_DATA_DIR: dataDir, SUBSET_TIMER_ALERTS: 'off' }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  await eventually(() => stdout.includes('\n'), 30_000);
  assert.deepEqual(Object.keys(JSON.parse(stdout)), ['ready', 'port', 'address']);
  const exited = new Promise((resolve) => child.on('exit', resolve));
  child.stdin.end();
  assert.equal(await within(exited, 5_000, 'the server to stop'), 0);
});
