import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';
import { connect, createServer, Server, Socket } from 'node:net';
import { basename, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'rolldown';
import { freePort } from '../../../scripts/fixtures/serve-on-free-port.mjs';
import { createClient } from '../src/daemon/index.mjs';
import { removeOpeningPages, writeOpeningPage } from '@subset.dev/local-access/opening-page';
import { startWebServer, PAGE_PREFIX, PortInUseError } from '../src/serve.mjs';
import { PACKAGE_ROOT, refuseSpawn, runCli } from './cli/helpers.mjs';
import { OLDER_DAEMON_MESSAGE, daemonBeforeBack, eventually, startTestDaemon, tempDataDir, within } from './daemon/helpers.mjs';

// The package test script builds dist/cli.mjs and copies the built board into web/ first.
const WEB_DIR = join(PACKAGE_ROOT, 'web');
const CLI = join(PACKAGE_ROOT, 'dist/cli.mjs');
const PAGE = { 'x-subset-request': '1' };
const isolatedEnv = (dataDir) => ({ PATH: process.env.PATH, HOME: dataDir, XDG_DATA_HOME: dataDir, XDG_STATE_HOME: dataDir,
  SUBSET_TIMER_DATA_DIR: dataDir, SUBSET_TIMER_ALERTS: 'off' });

/** Holds a 127.0.0.1 port, so a server trying it finds it in use. Released after the test. */
async function busyPort(t) {
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  return blocker.address().port;
}

/** One request to the web host with exact headers (a Host or Origin fetch would rewrite). */
function send(port, { method = 'GET', path = '/', headers = {}, body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: '127.0.0.1', port, method, path, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // Static files and bare 403s are not JSON.
        }
        resolve({ status: response.statusCode, headers: response.headers, text, json });
      });
    });
    outgoing.on('error', reject);
    outgoing.end(raw ?? (body === undefined ? undefined : JSON.stringify(body)));
  });
}

/** The token in a board URL's fragment. */
const tokenOf = (url) => new URLSearchParams(new URL(url).hash.slice(1)).get('session');
const BOARD_URL = /^http:\/\/127\.0\.0\.1:(\d+)\/#session=[\w-]{43}$/;

/** Posts a token as the page does. */
const postToken = (port, token, headers = {}) => send(port, { method: 'POST', path: '/api/session', headers: { ...PAGE, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...headers }, body: { nonce: token } });

/** Trades the board URL's token for a session, as the page does; resolves the headers of its later requests. */
async function signIn(port, url, headers) {
  const reply = await postToken(port, tokenOf(url), headers);
  assert.equal(reply.status, 200, reply.text);
  return { ...PAGE, cookie: reply.headers['set-cookie'][0].split(';')[0], 'x-subset-session': reply.json.session };
}

/** A change from the page: its headers and this server's Origin. */
const op = (port, page, name, input) => send(port, { method: 'POST', path: `/api/ops/${name}`, headers: { ...page, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: input });

/** Opens /api/events as the page does and collects its events. */
function openEvents(port, page) {
  const events = [];
  const waiters = [];
  let ended = false;
  let outgoing;
  const connected = new Promise((resolve, reject) => {
    outgoing = request({ host: '127.0.0.1', port, path: '/api/events', agent: false, headers: page }, (response) => {
      let buffer = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          events.push({ event: /^event: (.*)$/m.exec(block)[1], data: JSON.parse(/^data: (.*)$/m.exec(block)[1]) });
        }
        for (const waiter of waiters.splice(0)) waiter();
      });
      response.on('close', () => {
        ended = true;
        for (const waiter of waiters.splice(0)) waiter();
      });
      resolve(response);
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
  return {
    events,
    connected,
    get ended() {
      return ended;
    },
    async waitFor(predicate, what) {
      await within((async () => {
        while (!predicate(events)) await new Promise((resolve) => waiters.push(resolve));
      })(), 5_000, what);
    },
    close: () => outgoing.destroy()
  };
}

/** A web host proxying to an in-process daemon on a real Unix socket in a temp data directory, and a page's session with it. */
async function servedDaemon(t, options = {}) {
  const daemon = await startTestDaemon(t);
  const client = createClient({ dataDir: daemon.dataDir, spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort(), ...options });
  t.after(() => host.close());
  const link = host.openingUrl();
  return { ...daemon, host, port: host.port, link, page: await signIn(host.port, link) };
}

test('the server binds 127.0.0.1, a busy default port moves to the next free one, and --port requires its own', async (t) => {
  const busy = await busyPort(t);
  const client = createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: busy });
  t.after(() => host.close());
  assert.equal(host.server.address().address, '127.0.0.1');
  assert.ok(host.port > busy, `expected a port after ${busy}, got ${host.port}`);
  assert.equal(BOARD_URL.exec(host.openingUrl())?.[1], String(host.port), 'the URL names the port and carries a token');
  await assert.rejects(startWebServer({ client, webDir: WEB_DIR, port: busy, strictPort: true }), PortInUseError);
});

test('the first state carries the headers when the daemon accepts the stream before sending a frame', async (t) => {
  const dataDir = tempDataDir(t);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const accepting = Promise.withResolvers();
  const release = Promise.withResolvers();
  const upstream = createHttpServer(async (incoming, response) => {
    if (incoming.url !== '/v1/events') {
      response.writeHead(200).end('{}');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    accepting.resolve();
    await release.promise;
    response.end('event: state\ndata: {"structuredContent":{"timers":[]}}\n\n');
  });
  await new Promise((resolve) => upstream.listen(join(dataDir, 'daemon.sock'), resolve));
  const client = createClient({ dataDir, spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort() });
  t.after(async () => {
    release.resolve();
    await host.close();
    await new Promise((resolve) => upstream.close(resolve));
  });
  const stream = openEvents(host.port, await signIn(host.port, host.openingUrl()));
  await within(accepting.promise, 5_000, 'the daemon to accept the stream');
  const beforeState = await Promise.race([
    stream.connected.then(() => 'headers'),
    new Promise((resolve) => setTimeout(resolve, 50, 'waiting'))
  ]);
  assert.equal(beforeState, 'waiting');
  release.resolve();
  await stream.waitFor((events) => events.some(({ event }) => event === 'state'), 'the delayed state');
  assert.equal((await stream.connected).statusCode, 200);
  await eventually(() => stream.ended);
});

test('/api/* needs the page header, its own host and origin even with a session, and sends no CORS headers', async (t) => {
  const { port, host, daemon, page, link } = await servedDaemon(t);
  const own = `http://127.0.0.1:${port}`;
  const { cookie } = page;
  const session = (headers) => send(port, { method: 'POST', path: '/api/session', headers, body: { nonce: tokenOf(link) } });
  const refused = {
    'no header': await send(port, { path: '/api/timers', headers: { cookie } }),
    'cross-origin Origin': await send(port, { path: '/api/timers', headers: { ...page, origin: 'http://evil.example' } }),
    'cross-site fetch metadata': await send(port, { path: '/api/timers', headers: { ...page, 'sec-fetch-site': 'cross-site' } }),
    'another host name (DNS rebinding)': await send(port, { path: '/api/timers', headers: { ...page, host: `evil.example:${port}` } }),
    'a Host without the port': await send(port, { path: '/api/timers', headers: { ...page, host: '127.0.0.1' } }),
    'a change without Origin': await send(port, { method: 'POST', path: '/api/ops/create', headers: page, body: { timer: { kind: 'stopwatch' } } }),
    'a change from another origin': await send(port, { method: 'POST', path: '/api/ops/create', headers: { ...page, origin: 'http://localhost:1' }, body: { timer: { kind: 'stopwatch' } } }),
    'a preflight': await send(port, { method: 'OPTIONS', path: '/api/ops/create', headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-subset-request' } }),
    'events without the header': await send(port, { path: '/api/events', headers: { cookie } }),
    'the right token without the header': await session({ origin: own }),
    'the right token without Origin': await session(PAGE),
    'the right token from another origin': await session({ ...PAGE, origin: 'http://evil.example' })
  };
  for (const [name, reply] of Object.entries(refused)) {
    assert.equal(reply.status, 403, name);
    assert.deepEqual(Object.keys(reply.headers).filter((header) => header.startsWith('access-control-') || header === 'set-cookie'), [], name);
  }
  assert.equal(daemon.store.timers.length, 0, 'no refused change reached the daemon');

  const allowed = await send(port, { path: '/api/timers', headers: { ...page, origin: own, 'sec-fetch-site': 'same-origin' } });
  assert.equal(allowed.status, 200);
  assert.deepEqual(Object.keys(allowed.headers).filter((header) => header.startsWith('access-control-')), []);
  assert.equal((await send(port, { path: '/api/timers', headers: { ...page, host: `localhost:${port}` } })).status, 200);
  assert.equal((await send(port, { path: '/api/nope', headers: page })).status, 404);
  assert.equal((await send(port, { path: '/api/ops/constructor', method: 'POST', headers: { ...page, origin: own } })).status, 404);
  assert.equal((await send(port, { path: '/api/timers', method: 'DELETE', headers: { ...page, origin: own } })).status, 405);
  assert.equal((await send(port, { path: '/api/session', headers: PAGE })).status, 405);
});

test('/api/* refuses the page headers alone, and gives a session only for this run\'s token', async (t) => {
  const { port, host, daemon, page, link } = await servedDaemon(t);
  const token = tokenOf(link);
  const [name, session] = page.cookie.split('=');

  // What was enough without a session: the page header and this server's Origin.
  const timer = { timer: { kind: 'stopwatch' } };
  assert.equal((await op(port, PAGE, 'create', timer)).status, 401);
  for (const path of ['/api/timers', '/api/presets', '/api/events', '/api/nope']) {
    const reply = await send(port, { path, headers: PAGE });
    assert.equal(reply.status, 401, path);
    assert.equal(reply.json.error.code, 'no_session', path);
  }
  const wrongCookies = {
    'another value': `${name}=not-the-session`,
    'an empty value': `${name}=`,
    'the start of the session': `${name}=${session.slice(0, -1)}`,
    'the token instead of the session': `${name}=${token}`,
    'another port\'s cookie': `subset_timer_1=${session}`,
    'no name': session
  };
  for (const [what, cookie] of Object.entries(wrongCookies)) {
    assert.equal((await op(port, { ...page, cookie }, 'create', timer)).status, 401, what);
  }
  // A browser also sends the cookie to other servers on this computer, so the cookie alone is not enough.
  const key = page['x-subset-session'];
  assert.match(key, /^[\w-]{43}$/);
  assert.notEqual(key, session);
  for (const [what, sent] of Object.entries({ 'no key': undefined, 'an empty key': '', 'a wrong key': 'not-the-key', 'the start of the key': key.slice(0, -1), 'the session instead of the key': session })) {
    const headers = { ...PAGE, cookie: page.cookie, ...(sent === undefined ? {} : { 'x-subset-session': sent }) };
    assert.equal((await op(port, headers, 'create', timer)).status, 401, what);
    assert.equal((await send(port, { path: '/api/events', headers })).status, 401, what);
  }
  assert.equal(daemon.store.timers.length, 0, 'no refused change reached the daemon');

  const wrongTokens = {
    'a missing token': { body: {} },
    'no body': { body: undefined, raw: '', status: 400 },
    'null': { body: null },
    'a wrong token': { body: { nonce: 'not-the-token' } },
    'the start of the token': { body: { nonce: token.slice(0, -1) } },
    'a token that is not text': { body: { nonce: [tokenOf(host.openingUrl())] } },
    'the session instead of the token': { body: { nonce: session } }
  };
  for (const [what, { body, raw, status = 401 }] of Object.entries(wrongTokens)) {
    const reply = await send(port, { method: 'POST', path: '/api/session', headers: { ...PAGE, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body, raw });
    assert.equal(reply.status, status, what);
    assert.equal(reply.headers['set-cookie'], undefined, what);
    assert.equal(reply.json?.session, undefined, what);
  }

  // The link can only be used once. A fresh link gives each browser its own grant.
  const replay = await postToken(port, token);
  assert.equal(replay.status, 401);
  assert.equal(replay.headers['set-cookie'], undefined);
  const second = await postToken(port, tokenOf(host.openingUrl()));
  assert.equal(second.status, 200);
  assert.match(second.headers['set-cookie'][0], new RegExp(`^${name}=[\\w-]{43}; HttpOnly; SameSite=Strict; Path=/$`));
  assert.notEqual(second.headers['set-cookie'][0].split(';')[0], page.cookie);
  assert.notEqual(second.json.session, key);
  assert.notEqual(session, token);
  // Another local server's cookies, one of the same name among them, do not hide the page's own.
  const crowded = `theme=dark; ${name}=planted; ${page.cookie}`;
  assert.equal((await send(port, { path: '/api/timers', headers: { ...page, cookie: crowded } })).status, 200);

  // Nothing the server gives without a session holds the token.
  for (const path of ['/', '/api/timers', '/api/session']) {
    const reply = await send(port, { path, headers: PAGE });
    const given = `${reply.text}${JSON.stringify(reply.headers)}`;
    assert.ok(!given.includes(token) && !given.includes(key), path);
  }
});

test('each run has its own token and session', async (t) => {
  const first = await servedDaemon(t);
  const second = await servedDaemon(t);
  assert.notEqual(tokenOf(first.link), tokenOf(second.link));
  assert.equal((await postToken(second.port, tokenOf(first.host.openingUrl()))).status, 401);
  const borrowed = first.page.cookie.replace(`_${first.port}=`, `_${second.port}=`);
  assert.equal((await send(second.port, { path: '/api/timers', headers: { ...first.page, cookie: borrowed } })).status, 401);
});

test('the page takes its session from the URL, follows the daemon, and says when it has none', async (t) => {
  const { host, port, daemon } = await servedDaemon(t);
  const out = tempDataDir(t);
  await build({ input: join(PACKAGE_ROOT, '../../apps/timer/src/transport.ts'), platform: 'node', logLevel: 'silent', output: { dir: out, format: 'esm', entryFileNames: 'transport.mjs' } });
  const { actions, followState } = await import(pathToFileURL(join(out, 'transport.mjs')));

  // A browser tab: relative URLs, a cookie jar, and an address bar.
  const browserFetch = globalThis.fetch;
  const jar = new Map();
  let reloads = 0;
  let hashChanged;
  const address = (url) => {
    const { pathname, search, hash } = new URL(url);
    return { pathname, search, hash, reload: () => reloads++ };
  };
  t.after(() => {
    globalThis.fetch = browserFetch;
    for (const name of ['location', 'history', 'addEventListener', 'removeEventListener']) delete globalThis[name];
  });
  const origin = `http://127.0.0.1:${port}`;
  globalThis.fetch = async (path, init) => {
    const reply = await browserFetch(`${origin}${path}`, { ...init, headers: { ...init.headers, origin, cookie: [...jar].map((pair) => pair.join('=')).join('; ') } });
    for (const cookie of reply.headers.getSetCookie()) jar.set(...cookie.split(';')[0].split('='));
    return reply;
  };
  globalThis.history = { replaceState: (_state, _title, url) => (globalThis.location = address(`${origin}${url}`)) };
  globalThis.addEventListener = (type, listener) => (assert.equal(type, 'hashchange'), (hashChanged = listener));
  globalThis.removeEventListener = () => {};

  /** Loads the page at `url` and resolves its first connection other than connecting, then leaves it. */
  const load = async (url, whileOpen = async () => {}) => {
    globalThis.location = address(url);
    let stop;
    const states = [];
    try {
      const connection = await within(new Promise((resolve) => (stop = followState({ onState: (state) => states.push(state), onConnection: resolve }))), 5_000, 'a connection');
      await whileOpen(states);
      return connection;
    } finally {
      stop?.();
    }
  };

  assert.equal(await load(`${origin}/`, async () => {
    hashChanged();
    assert.equal(reloads, 0);
    // The board's URL pasted into the open tab changes only its fragment, so the page loads itself again.
    globalThis.location = address(host.openingUrl());
    hashChanged();
    assert.equal(reloads, 1);
  }), 'no-session', 'without the token');
  await assert.rejects(actions.invoke('create', { timer: { kind: 'stopwatch' } }), /Open the board again/);
  assert.equal(await load(`${origin}/#session=not-the-token`), 'no-session', 'with a wrong token');
  assert.equal(globalThis.location.hash, '', 'a refused token leaves the address bar');
  assert.equal(daemon.store.timers.length, 0);

  assert.equal(await load(host.openingUrl(), async (states) => {
    assert.equal(globalThis.location.hash, '', 'the token leaves the address bar');
    await actions.invoke('create', { timer: { kind: 'stopwatch' } });
    await eventually(() => states.at(-1)?.timers.length === 1);
  }), 'live');
  // Reloading the page, whose URL no longer has the token, keeps the session.
  assert.equal(await load(`${origin}/`), 'live');
});

test('a host on port 80 accepts the portless Host and Origin browsers send, and still refuses others', async (t) => {
  // Binding 80 needs privileges, so only the socket moves to a free port; the host is configured for 80.
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (port, ...rest) {
    return listen.call(this, port === 80 ? 0 : port, ...rest);
  };
  let host;
  try {
    host = await startWebServer({ client: createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn }), webDir: WEB_DIR, port: 80, strictPort: true });
  } finally {
    Server.prototype.listen = listen;
  }
  t.after(() => host.close());
  assert.equal(host.port, 80);
  const port = host.server.address().port;
  const page = await signIn(port, host.openingUrl(), { host: '127.0.0.1', origin: 'http://127.0.0.1' });
  // http://127.0.0.1/ sends Host 127.0.0.1 and Origin http://127.0.0.1: browsers drop the default port.
  for (const name of ['127.0.0.1', '127.0.0.1:80', 'localhost', 'localhost:80']) {
    assert.equal((await send(port, { headers: { host: name } })).status, 200, name);
    const origin = `http://${name.replace(':80', '')}`;
    const change = await send(port, { method: 'POST', path: '/api/ops/pause', headers: { ...page, host: name, origin, 'content-type': 'application/json' }, body: { id: 'none' } });
    assert.equal(change.status, 503, `${name} with ${origin} reaches the proxy (no daemon runs here)`);
  }
  for (const [name, origin] of [['127.0.0.1', 'http://evil.example'], ['127.0.0.1', 'http://127.0.0.1:4175'], ['127.0.0.1:80', 'http://localhost']]) {
    assert.equal((await send(port, { method: 'POST', path: '/api/ops/pause', headers: { ...page, host: name, origin }, body: { id: 'none' } })).status, 403, `${name} with ${origin}`);
  }
  for (const name of ['evil.example', 'evil.example:80', '127.0.0.1:4175']) {
    assert.equal((await send(port, { headers: { host: name } })).status, 403, name);
  }
});

/** Sends text on one connection as it is, and waits for the answers on it. */
async function rawConnection(t, port) {
  const socket = connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  let text = '';
  let closed = false;
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => { text += chunk; });
  socket.on('error', () => {});
  socket.on('close', () => { closed = true; });
  return { write: (data) => socket.write(data), get text() { return text; }, get closed() { return closed; } };
}

test('a body that is refused after its browser was removed gets one answer, and its connection goes on', async (t) => {
  const { host, port, page: owner } = await servedDaemon(t);
  const guest = await signIn(port, host.openingUrl());
  const own = { ...PAGE, origin: `http://127.0.0.1:${port}` };
  const { id } = (await send(port, { path: '/api/browsers', headers: guest })).json.browsers.find(({ current }) => current);
  const connection = await rawConnection(t, port);
  const head = (method, path, more) => [`${method} ${path} HTTP/1.1`, `host: 127.0.0.1:${port}`, ...Object.entries({ ...guest, ...more }).map((pair) => pair.join(': ')), '', ''].join('\r\n');
  const reading = once(host.server, 'request');
  connection.write(`${head('POST', '/api/ops/start', { origin: own.origin, 'content-type': 'application/json', 'content-length': 9 })}{"tim`);
  await within(reading, 5_000, 'the operation to arrive');
  assert.deepEqual((await send(port, { method: 'DELETE', path: `/api/browsers/${id}`, headers: { ...owner, origin: own.origin } })).json.removed, [id]);
  connection.write('er":');
  await eventually(() => connection.text.includes('The request body is not JSON.'));
  connection.write(head('GET', '/api/timers'));
  await eventually(() => connection.closed || connection.text.includes('no_session'));
  assert.equal(connection.closed, false);
  assert.deepEqual(connection.text.match(/HTTP\/1\.1 \d+/g), ['HTTP/1.1 400', 'HTTP/1.1 401']);
});

test('operations proxied end to end change the daemon state, and its errors pass through', async (t) => {
  const { port, daemon, page } = await servedDaemon(t);
  const started = await op(port, page, 'start', { timer: { kind: 'countdown', durationMs: 60_000 }, name: 'Tea' });
  assert.equal(started.status, 200);
  const { id } = started.json.timer.definition;
  assert.deepEqual(daemon.store.timers.map((timer) => [timer.definition.id, timer.runtime.status]), [[id, 'running']]);

  assert.equal((await op(port, page, 'pause', { id })).status, 200);
  assert.equal(daemon.store.timers[0].runtime.status, 'paused');
  const listed = await send(port, { path: '/api/timers', headers: page });
  assert.deepEqual(listed.json.structuredContent.timers.map((timer) => [timer.definition.name, timer.runtime.status]), [['Tea', 'paused']]);
  const presets = await send(port, { path: '/api/presets', headers: page });
  assert.ok(presets.json.presets.some((preset) => preset.id === 'tabata'));

  // The daemon's refusals reach the page as they are.
  const missing = await op(port, page, 'resume', { id: 't_00000000' });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'not_found');
  const malformed = await send(port, { method: 'POST', path: '/api/ops/create', headers: { ...page, origin: `http://127.0.0.1:${port}` }, raw: '{"timer":' });
  assert.equal(malformed.status, 400);
  assert.equal((await op(port, page, 'remove', { id })).status, 200);
  assert.deepEqual(daemon.store.timers, []);
});

test('the event stream carries a state event after an operation and lets go of the daemon when the page leaves', async (t) => {
  const { port, daemon, page } = await servedDaemon(t);
  const stream = openEvents(port, page);
  const response = await stream.connected;
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'], /^text\/event-stream/);
  await stream.waitFor((events) => events.some((event) => event.event === 'state'), 'the first state');
  assert.deepEqual(stream.events[0].data.structuredContent.timers, []);

  const started = await op(port, page, 'start', { timer: { kind: 'stopwatch' } });
  const { id } = started.json.timer.definition;
  await stream.waitFor((events) => events.some((event) => event.event === 'state' && event.data.structuredContent.timers.some((timer) => timer.definition.id === id)), 'a state with the new timer');
  assert.ok(stream.events.every((event) => ['state', 'heartbeat'].includes(event.event)), 'alerts stay with the daemon');

  assert.equal(daemon.subscriberCount, 1);
  stream.close();
  await eventually(() => daemon.subscriberCount === 0);
});

test('the first state leaves in one write with the headers of the event stream', async (t) => {
  const { port, page } = await servedDaemon(t);
  // Each _write or _writev of a socket is one write to the system. WebKit can hold back a small second one.
  const writes = [];
  const record = (socket, chunks) => {
    if (socket.localPort === port) writes.push(Buffer.concat(chunks.map(({ chunk, encoding }) => Buffer.from(chunk, encoding))).toString('utf8'));
  };
  const { _write, _writev } = Socket.prototype;
  t.after(() => Object.assign(Socket.prototype, { _write, _writev }));
  Socket.prototype._write = function (chunk, encoding, done) {
    record(this, [{ chunk, encoding }]);
    return _write.call(this, chunk, encoding, done);
  };
  Socket.prototype._writev = function (chunks, done) {
    record(this, chunks);
    return _writev.call(this, chunks, done);
  };
  // The daemon's first state must be there before the headers go, each time.
  for (let time = 1; time <= 5; time += 1) {
    writes.length = 0;
    const stream = openEvents(port, page);
    await stream.waitFor((events) => events.length > 0, 'the first state');
    stream.close();
    assert.match(writes[0], /^HTTP\/1\.1 200 OK\r\n[^]*\r\n\r\n[^]*event: state\ndata: \{.*\}\n\n/, `stream ${time}`);
  }
});

test('a daemon that cannot be reached is a 503, and closing the host ends open streams', async (t) => {
  // No daemon is listening and this client may not start one.
  const client = createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort() });
  t.after(() => host.close());
  // Signing in needs no daemon.
  const headers = await signIn(host.port, host.openingUrl());
  for (const path of ['/api/timers', '/api/presets', '/api/events']) {
    const reply = await send(host.port, { path, headers });
    assert.equal(reply.status, 503, path);
    assert.equal(reply.json.error.code, 'daemon_unavailable', path);
  }

  const { port, daemon, host: served, page } = await servedDaemon(t);
  const stream = openEvents(port, page);
  await stream.waitFor((events) => events.length > 0, 'the first state');
  assert.equal(daemon.subscriberCount, 1);
  await within(served.close(), 5_000, 'the web host to close');
  await eventually(() => stream.ended);
  await eventually(() => daemon.subscriberCount === 0);
});

test('the static board is served with its title and favicon, and other paths are 404', async (t) => {
  const { port } = await servedDaemon(t);
  const index = await send(port);
  assert.equal(index.status, 200);
  assert.match(index.headers['content-type'], /^text\/html/);
  assert.match(index.text, /<title>Timer<\/title>/);
  assert.match(index.text, /rel="icon" href="\/favicon\.svg"/);
  assert.match(index.headers['content-security-policy'], /default-src 'self'/);
  const asset = /src="(\/assets\/[^"]+\.js)"/.exec(index.text)[1];
  assert.match((await send(port, { path: asset })).headers['content-type'], /^text\/javascript/);
  assert.equal((await send(port, { path: '/favicon.svg' })).headers['content-type'], 'image/svg+xml');
  for (const path of ['/nope', '/%2e%2e/package.json', '/assets/', '/%E0%A4%A']) assert.equal((await send(port, { path })).status, 404, path);
  assert.equal((await send(port, { method: 'POST', path: '/', headers: { origin: `http://127.0.0.1:${port}` } })).status, 405);
});

test('serve prints its URL, opens the browser unless --no-open, and stops when asked', async (t) => {
  const { dataDir } = await startTestDaemon(t);
  const client = createClient({ dataDir, spawn: refuseSpawn });
  for (const noOpen of [false, true]) {
    const port = await freePort();
    const opened = [];
    let stdout = '';
    let stop;
    const stopped = new Promise((resolve) => (stop = resolve));
    const running = runCli(['serve', '--port', String(port), '--json', ...(noOpen ? ['--no-open'] : [])], {
      client,
      stdout: (text) => { stdout += text; },
      openUrl: (url) => opened.push(url),
      untilStopped: async () => {
        assert.equal((await send(port)).status, 200);
        await stopped;
      }
    });
    await eventually(() => stdout !== '' && (noOpen || opened.length > 0));
    stop();
    const result = await running;
    assert.equal(result.code, 0, result.stderr);
    // The process that started serve gets the URL the browser is opened on, with this run's token.
    const { url, ...rest } = JSON.parse(stdout);
    assert.deepEqual(rest, { port, address: `http://127.0.0.1:${port}` });
    assert.equal(BOARD_URL.exec(url)?.[1], String(port));
    assert.deepEqual(opened, noOpen ? [] : [url]);
    assert.equal(result.stderr, '');
    await assert.rejects(send(port), { code: 'ECONNREFUSED' });
  }
});

for (const platform of ['darwin', 'linux']) {
  test(`the program that opens the browser on ${platform} gets a private page, never the link or its token`, async (t) => {
    const dataDir = tempDataDir(t);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const bin = join(dataDir, 'bin');
    mkdirSync(bin);
    // Stand-ins for the system's openers write down what they were given.
    const calls = join(dataDir, 'calls');
    for (const name of ['open', 'xdg-open']) writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name}" "$@" > '${calls}.part' && /bin/mv '${calls}.part' '${calls}'\n`, { mode: 0o700 });
    const { platform: actual, env: { PATH } } = process;
    Object.defineProperty(process, 'platform', { value: platform });
    process.env.PATH = bin;
    t.after(() => {
      Object.defineProperty(process, 'platform', { value: actual });
      process.env.PATH = PATH;
    });
    const client = createClient({ dataDir, spawn: refuseSpawn });
    const pages = () => readdirSync(dataDir).filter((name) => name.startsWith('timer-open-'));
    /** Runs `serve`, calls `during` once it is up, then stops it. Returns the printed link. */
    const serve = async (during) => {
      const port = await freePort();
      let output = '';
      const result = await runCli(['serve', '--port', String(port), '--json'], {
        client, stdout: (text) => { output += text; },
        untilStopped: async () => { await eventually(() => output !== ''); await during(port); },
      });
      assert.equal(result.code, 0, result.stderr);
      return JSON.parse(output).url;
    };

    // The page of a killed run goes at the next start; that of a run that still serves stays, as do other files.
    const killed = spawnSync(process.execPath, ['--version']).pid;
    const kept = [`timer-open-${process.ppid}-${'a'.repeat(32)}`, 'timer-open-notes'];
    for (const name of [`timer-open-${killed}-${'a'.repeat(32)}`, ...kept]) mkdirSync(join(dataDir, name));
    let given;
    const url = await serve(async (port) => {
      await eventually(() => existsSync(calls));
      const [name, page, ...rest] = readFileSync(calls, 'utf8').trimEnd().split('\n');
      assert.deepEqual([name, rest], [platform === 'darwin' ? 'open' : 'xdg-open', []]);
      assert.equal(statSync(page).mode & 0o777, 0o600);
      assert.equal(statSync(join(page, '..')).mode & 0o777, 0o700);
      given = { page, link: /url=([^"]+)">/.exec(readFileSync(page, 'utf8'))[1] };
      assert.equal(pages().length, 3);
      assert.equal((await postToken(port, 'wrong')).status, 401);
      assert.ok(existsSync(page), 'a refused token leaves the page');
      assert.equal((await postToken(port, tokenOf(given.link))).status, 200);
      await eventually(() => !existsSync(join(page, '..')));
      assert.deepEqual(pages().sort(), [...kept].sort());
    });
    assert.equal(given.link, url);
    assert.ok(given.page.startsWith(join(dataDir, PAGE_PREFIX)) && !given.page.includes(tokenOf(url)), given.page);

    // Without an exchange the page goes when the server stops.
    await serve(() => eventually(() => pages().length === 3));
    assert.deepEqual(pages().sort(), [...kept].sort());

    // When the browser cannot be started, the link is still printed and no page stays.
    process.env.PATH = dataDir;
    assert.match(await serve(() => eventually(() => pages().length === 2)), BOARD_URL);
  });
}

/** Puts `platform` in place, and `open` and `xdg-open` stand-ins that run `script` as the only programs on the PATH. */
function fakeOpener(t, platform, script) {
  const bin = tempDataDir(t);
  mkdirSync(bin, { recursive: true });
  if (script !== null) for (const name of ['open', 'xdg-open']) writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  const { platform: actual, env: { PATH } } = process;
  Object.defineProperty(process, 'platform', { value: platform });
  process.env.PATH = bin;
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: actual });
    process.env.PATH = PATH;
  });
  return bin;
}

test('a delayed opener can still read the private page after serve prints the link', async (t) => {
  const bin = fakeOpener(t, 'darwin', `/bin/sleep 5.5
test -f "$1" && : > "\${0%/*}"/page-read
: > "\${0%/*}"/finished`);
  const dataDir = tempDataDir(t);
  const client = createClient({ dataDir, spawn: refuseSpawn });
  let stdout = '';
  const result = await runCli(['serve', '--port', String(await freePort())], {
    client,
    stdout: (text) => { stdout += text; },
    untilStopped: async () => {
      await eventually(() => stdout.includes('Press Ctrl-C'), 10_000);
      assert.match(stdout, /^Open http:\/\/127\.0\.0\.1:/m);
      await eventually(() => existsSync(join(bin, 'finished')));
      assert.ok(existsSync(join(bin, 'page-read')), 'the browser could still read the handoff after the deadline');
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(!readdirSync(dataDir).some((name) => name.startsWith(PAGE_PREFIX)), 'stopping removes the handoff');
});

const PRINTED = {
  'macOS with the private page opened': { platform: 'darwin', plain: true },
  'macOS with --no-open': { platform: 'darwin', noOpen: true },
  'Linux with the private page opened': { platform: 'linux' },
  'macOS when the opener fails': { platform: 'darwin', script: 'exit 1' },
  'macOS when the opener gives no answer in time': { platform: 'darwin', script: 'exec /bin/sleep 7' },
  'macOS when the opener is missing': { platform: 'darwin', script: null },
  'macOS when the private page cannot be written': { platform: 'darwin', unwritable: true }
};
for (const [name, { platform, plain = false, noOpen = false, script = 'exit 0', unwritable = false }] of Object.entries(PRINTED)) {
  test(`serve prints the ${plain ? 'plain address' : 'link with its token'}, and --json always the link: ${name}`, async (t) => {
    // With --no-open the stand-in would leave a mark beside itself; elsewhere it writes nothing, as it may outlive the test.
    const bin = fakeOpener(t, platform, noOpen ? ': > "${0%/*}/ran"' : script);
    const dataDir = tempDataDir(t);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    // A file in the client's data folder's place: no page can be made in it.
    if (unwritable) writeFileSync(join(dataDir, 'file'), '');
    const client = createClient({ dataDir: unwritable ? join(dataDir, 'file') : dataDir, spawn: refuseSpawn });
    for (const json of [false, true]) {
      const port = await freePort();
      let stdout = '';
      const result = await runCli(['serve', '--port', String(port), ...(noOpen ? ['--no-open'] : []), ...(json ? ['--json'] : [])], {
        client,
        stdout: (text) => (stdout += text),
        untilStopped: () => eventually(() => stdout !== '', 15_000)
      });
      assert.equal(result.code, 0, result.stderr);
      if (json) {
        const { url, ...rest } = JSON.parse(stdout);
        assert.deepEqual(rest, { port, address: `http://127.0.0.1:${port}` });
        assert.equal(BOARD_URL.exec(url)?.[1], String(port));
        continue;
      }
      const lines = stdout.trimEnd().split('\n');
      assert.equal(lines[0], `Timer is at http://127.0.0.1:${port}/`);
      if (plain) assert.match(stdout, /If the board did not open/);
      else assert.equal(BOARD_URL.exec(/^Open (\S+)$/m.exec(stdout)?.[1])?.[1], String(port));
      if (noOpen) assert.ok(!existsSync(join(bin, 'ran')), 'no browser is opened');
    }
  });
}

test('serve on macOS stops while the browser is still opening, and prints no address then', async (t) => {
  fakeOpener(t, 'darwin', null);
  const client = createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn });
  const port = await freePort();
  const result = await within(runCli(['serve', '--port', String(port)], { client, openUrl: () => new Promise(() => {}), untilStopped: async () => {} }), 5_000, 'serve to stop');
  assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
  await assert.rejects(send(port), { code: 'ECONNREFUSED' });
});

test('the clean-up of opening pages removes only their own file, and a folder only when it is empty', async (t) => {
  const dataDir = tempDataDir(t);
  const outside = tempDataDir(t);
  const folder = (letter) => join(dataDir, `${PAGE_PREFIX}${letter.repeat(32)}`);
  for (const directory of [folder('a'), folder('b'), outside]) mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const file of [join(folder('a'), 'open.html'), join(folder('a'), 'notes'), join(folder('b'), 'open.html'), join(outside, 'open.html'), folder('d')]) writeFileSync(file, 'x');
  symlinkSync(outside, folder('c'));
  removeOpeningPages(dataDir, PAGE_PREFIX);
  const link = 'http://127.0.0.1:1/#session=test-link';
  const file = await writeOpeningPage(dataDir, PAGE_PREFIX, link, WEB_DIR);
  const own = join(file, '..');
  renameSync(own, join(outside, 'moved'));
  symlinkSync(outside, own);
  removeOpeningPages(dataDir, PAGE_PREFIX, 'test-link');
  unlinkSync(own);
  assert.deepEqual(readdirSync(dataDir).sort(), [folder('a'), folder('c'), folder('d')].map((path) => basename(path)));
  assert.deepEqual(readdirSync(folder('a')), ['notes']);
  assert.deepEqual(readdirSync(outside).sort(), ['moved', 'open.html']);
});

test('serve closes its host when opening the browser or waiting for Ctrl-C fails', async (t) => {
  const client = createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn });
  const failures = {
    'the browser opener throws': (port) => ({ openUrl: () => { throw new Error('no opener'); }, untilStopped: () => new Promise(() => {}), port }),
    'waiting for Ctrl-C rejects': (port) => ({ openUrl: () => {}, untilStopped: async () => { assert.equal((await send(port)).status, 200); throw new Error('no signals'); }, port })
  };
  for (const [name, io] of Object.entries(failures)) {
    const { port, ...callbacks } = io(await freePort());
    const result = await within(runCli(['serve', '--port', String(port), '--json'], { client, ...callbacks }), 5_000, name);
    assert.notEqual(result.code, 0, name);
    await assert.rejects(send(port), { code: 'ECONNREFUSED' }, name);
  }
});

test('serve --port with a busy or invalid port fails with exit 2', async (t) => {
  const busy = await busyPort(t);
  const client = createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn });
  const taken = await runCli(['serve', '--port', String(busy), '--no-open'], { client });
  assert.equal(taken.code, 2);
  assert.match(taken.stderr, new RegExp(`Port ${busy} is in use`));
  for (const port of ['0', '65536', 'abc', '80.5']) {
    assert.equal((await runCli(['serve', '--port', port, '--no-open'], { client })).code, 2, port);
  }
  // The built CLI exits 2 as well.
  const built = spawnSync(process.execPath, [CLI, 'serve', '--no-open', '--port', String(busy)], { env: isolatedEnv(tempDataDir(t)), encoding: 'utf8', timeout: 20_000 });
  assert.equal(built.status, 2, built.stderr);
});

test('the built CLI serves the board, starts the daemon for the page, and exits on Ctrl-C with a stream open', async (t) => {
  const dataDir = tempDataDir(t);
  const port = await freePort();
  const child = spawn(process.execPath, [CLI, 'serve', '--no-open', '--port', String(port)], { env: isolatedEnv(dataDir), stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  t.after(async () => {
    if (child.exitCode === null) { child.kill('SIGTERM'); await exited; }
    spawnSync(process.execPath, [CLI, 'daemon', 'stop'], { env: isolatedEnv(dataDir), stdio: 'ignore', timeout: 10_000 });
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  await eventually(() => stdout.includes('Press Ctrl-C'), 10_000);
  const [, url] = /^Open (\S+)$/m.exec(stdout);
  assert.equal(BOARD_URL.exec(url)?.[1], String(port));
  const page = await signIn(port, url);

  assert.match((await send(port)).text, /<title>Timer<\/title>/);
  // The first timer request starts the per-user daemon, as any command does.
  const started = await op(port, page, 'start', { timer: { kind: 'countdown', durationMs: 60_000 } });
  assert.equal(started.status, 200, started.text);
  const stream = openEvents(port, page);
  await stream.waitFor((events) => events.some((event) => event.event === 'state' && event.data.structuredContent.timers.length === 1), 'the started timer');

  child.kill('SIGINT');
  assert.deepEqual(await within(exited, 5_000, 'serve to exit'), { code: 0, signal: null });
  await eventually(() => stream.ended);
  // The daemon outlives the web host, and the timer the page started keeps running.
  const status = spawnSync(process.execPath, [CLI, 'list', '--json'], { env: isolatedEnv(dataDir), encoding: 'utf8', timeout: 20_000 });
  assert.equal(JSON.parse(status.stdout).structuredContent.timers[0].projection.status, 'running');
});

test('the page asking an older running daemon to go back gets the message that says what to do', async (t) => {
  const { daemon, op: run } = await startTestDaemon(t);
  const { id } = (await run('start', { timer: { kind: 'stopwatch' } })).body.timer.definition;
  const client = createClient({ dataDir: await daemonBeforeBack(t, daemon), spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort() });
  t.after(() => host.close());
  const reply = await op(host.port, await signIn(host.port, host.openingUrl()), 'back', { id });
  assert.equal(reply.status, 409);
  assert.deepEqual(reply.json, { error: { code: 'invalid_state', message: OLDER_DAEMON_MESSAGE } });
});

test('a change waiting for the daemon is refused if its browser was removed before dispatch', async (t) => {
  const dataDir = tempDataDir(t);
  const starting = Promise.withResolvers();
  const client = createClient({
    dataDir,
    spawn() {
      starting.resolve();
      return { on() {}, unref() {} };
    }
  });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort() });
  t.after(() => host.close());
  const owner = await signIn(host.port, host.openingUrl());
  const guest = await signIn(host.port, host.openingUrl());
  const { id } = (await send(host.port, { path: '/api/browsers', headers: guest })).json.browsers.find(({ current }) => current);
  const pending = op(host.port, guest, 'start', { timer: { kind: 'stopwatch', name: 'Waiting timer' } });
  void pending.catch(() => {}); // Closing the host also settles this if an earlier assertion fails.
  await within(starting.promise, 5_000, 'the daemon startup attempt');
  const removed = await send(host.port, {
    method: 'DELETE', path: `/api/browsers/${id}`, headers: { ...owner, origin: host.address }
  });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.json.removed, [id]);

  const daemon = await startTestDaemon(t, { dataDir });
  const refused = await within(pending, 5_000, 'the queued timer request');
  assert.equal(refused.status, 401);
  const list = await daemon.call('GET', '/v1/timers');
  assert.deepEqual(list.body.structuredContent.timers, []);
});

test('a change waiting for the daemon is refused after the board closes', async (t) => {
  const waiting = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const finished = Promise.withResolvers();
  let dispatched = false;
  const client = {
    paths: { dataDir: tempDataDir(t) },
    async op(_name, _input, authorize) {
      waiting.resolve();
      try {
        await ready.promise;
        authorize();
        dispatched = true;
        return { status: 200, body: {} };
      } finally { finished.resolve(); }
    }
  };
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort() });
  t.after(async () => { ready.resolve(); await host.close(); });
  const browser = await signIn(host.port, host.openingUrl());
  const pending = op(host.port, browser, 'start', { timer: { kind: 'stopwatch' } });
  void pending.catch(() => {});
  await within(waiting.promise, 5_000, 'the queued timer request');
  await host.close();
  ready.resolve();
  await within(finished.promise, 5_000, 'the dispatch check');
  await assert.rejects(pending);
  assert.equal(dispatched, false);
});

test('the desktop grants one browser, revocation closes its stream, and a restart asks again', async (t) => {
  const { dataDir } = await startTestDaemon(t);
  const client = createClient({ dataDir, spawn: refuseSpawn });
  const port = await freePort();
  let allow;
  const answer = new Promise((resolve) => { allow = resolve; });
  const start = () => startWebServer({ client, webDir: WEB_DIR, port, strictPort: true, confirm: () => answer });
  const host = await start();
  t.after(() => host.close());
  const origin = `http://127.0.0.1:${port}`;
  const headers = { ...PAGE, origin, 'content-type': 'application/json' };
  const first = await signIn(port, host.openingUrl());
  const asked = await send(port, { headers, method: 'POST', path: '/api/browser-request', body: {} });
  assert.equal(asked.status, 201);
  assert.match(asked.json.number, /^\d{4}$/);
  const path = '/api/browser-request/' + asked.json.id;
  const ask = () => send(port, { path, headers: { ...PAGE, 'x-subset-browser-request': asked.json.secret } });
  assert.equal((await ask()).json.state, 'waiting');
  assert.equal((await send(port, { path: '/api/timers', headers })).status, 401);
  allow('yes');
  const granted = await ask();
  assert.equal(granted.json.state, 'yes');
  const second = { ...headers, cookie: granted.headers['set-cookie'][0].split(';')[0], 'x-subset-session': granted.json.session };
  assert.equal((await ask()).status, 404);
  const stream = openEvents(port, second);
  await stream.waitFor((events) => events.some(({ event }) => event === 'state'), 'a granted browser sees the board');
  const mine = (await send(port, { headers: second, path: '/api/browsers' })).json.browsers.find(({ current }) => current);
  const removed = await send(port, { headers: { ...first, origin }, method: 'DELETE', path: '/api/browsers/' + mine.id });
  assert.deepEqual(removed.json.removed, [mine.id]);
  await eventually(() => stream.ended);
  assert.equal((await send(port, { path: '/api/timers', headers: second })).status, 401);

  await host.close();
  const restarted = await start();
  t.after(() => restarted.close());
  assert.equal((await send(port, { path: '/api/timers', headers: first })).status, 401);
  assert.equal((await send(port, { path: '/api/timers', headers: second })).status, 401);
  assert.ok(!existsSync(join(dataDir, 'timer-browsers.json')));
});

test('showing an approved request again never lets the browser in, only its poll does', async (t) => {
  const { dataDir } = await startTestDaemon(t);
  const client = createClient({ dataDir, spawn: refuseSpawn });
  let allow;
  const answer = new Promise((resolve) => { allow = resolve; });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort(), confirm: () => answer });
  t.after(() => host.close());
  const { port } = host;
  const headers = { ...PAGE, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' };
  const first = await signIn(port, host.openingUrl());
  const browsers = async () => (await send(port, { headers: first, path: '/api/browsers' })).json.browsers;
  const asked = (await send(port, { headers, method: 'POST', path: '/api/browser-request', body: {} })).json;
  const path = `/api/browser-request/${asked.id}`;
  const own = { ...headers, 'x-subset-browser-request': asked.secret };
  const show = () => send(port, { method: 'POST', path: `${path}/show`, headers: own, body: {} });
  allow('yes');
  let shown = await show();
  for (let attempt = 0; attempt < 100 && shown.json.state !== 'yes'; attempt++) shown = await show();
  for (const reply of [shown, await show(), await show()]) {
    assert.deepEqual(reply.json, { state: 'yes' });
    assert.equal(reply.headers['set-cookie'], undefined);
  }
  assert.equal((await browsers()).length, 1);
  const polled = await send(port, { path, headers: own });
  assert.equal(polled.json.state, 'yes');
  assert.ok(polled.json.session && polled.headers['set-cookie']);
  assert.equal((await browsers()).length, 2);
  assert.equal((await show()).status, 404);
  assert.equal((await send(port, { path, headers: own })).status, 404);
  assert.equal((await browsers()).length, 2);
});

test('Timer uses the first plain name Devroll assigns and accepts only that plain name', async (t) => {
  const { port, host } = await servedDaemon(t);
  const called = [];
  await host.attachName({
    interactive: false,
    load: async () => ({
      ensurePlainNames: async ({ app }) => { called.push(app); return {}; },
      async attach({ name, port: upstream }) {
        called.push({ name, upstream });
        if (name === 'timer') return { fallback: true, code: 'DEVFN_LOCAL_NAME_HELD' };
        const url = 'https://subset-timer.localhost';
        return { url, urls: [url], release: async () => { called.push('release'); } };
      },
    }),
  });
  assert.equal(host.address, 'https://subset-timer.localhost');
  assert.equal((await send(port, { headers: { host: 'timer.localhost' } })).status, 403);
  const page = await postToken(port, tokenOf(host.openingUrl()), { host: 'subset-timer.localhost', origin: host.address });
  assert.equal(page.status, 200);
  assert.match(page.headers['set-cookie'][0], /^__Host-subset_timer=[\w-]{43}; HttpOnly; Secure; SameSite=Strict; Path=\/$/);
  await host.close();
  assert.deepEqual(called, ['timer', { name: 'timer', upstream: port }, { name: 'subset-timer', upstream: port }, 'release']);
});
