import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer, Server } from 'node:net';
import { basename, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'rolldown';
import { createClient } from '../src/daemon/index.mjs';
import { openingPage } from '../src/opening-page.mjs';
import { startWebServer, PortInUseError } from '../src/serve.mjs';
import { PACKAGE_ROOT, refuseSpawn, runCli } from './cli/helpers.mjs';
import { OLDER_DAEMON_MESSAGE, daemonBeforeBack, eventually, startTestDaemon, tempDataDir, within } from './daemon/helpers.mjs';

// The package test script builds dist/cli.mjs and copies the built board into web/ first.
const WEB_DIR = join(PACKAGE_ROOT, 'web');
const CLI = join(PACKAGE_ROOT, 'dist/cli.mjs');
const PAGE = { 'x-subset-timer': '1' };

/** Holds a 127.0.0.1 port, so a server trying it finds it in use. Released after the test. */
async function busyPort(t) {
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  return blocker.address().port;
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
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
const tokenOf = (url) => new URLSearchParams(new URL(url).hash.slice(1)).get('token');
const BOARD_URL = /^http:\/\/127\.0\.0\.1:(\d+)\/#token=[\w-]{43}$/;

/** Posts a token as the page does. */
const postToken = (port, token, headers = {}) => send(port, { method: 'POST', path: '/api/session', headers: { ...PAGE, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...headers }, body: { token } });

/** Trades the board URL's token for a session, as the page does; resolves the headers of its later requests. */
async function signIn(port, url, headers) {
  const reply = await postToken(port, tokenOf(url), headers);
  assert.equal(reply.status, 204, reply.text);
  return { ...PAGE, cookie: reply.headers['set-cookie'][0].split(';')[0], 'x-subset-session': reply.headers['x-subset-session'] };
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
  return { ...daemon, host, port: host.port, page: await signIn(host.port, host.url) };
}

test('the server binds 127.0.0.1, a busy default port moves to the next free one, and --port requires its own', async (t) => {
  const busy = await busyPort(t);
  const client = createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: busy });
  t.after(() => host.close());
  assert.equal(host.server.address().address, '127.0.0.1');
  assert.ok(host.port > busy, `expected a port after ${busy}, got ${host.port}`);
  assert.equal(BOARD_URL.exec(host.url)?.[1], String(host.port), 'the URL names the port and carries a token');
  await assert.rejects(startWebServer({ client, webDir: WEB_DIR, port: busy, strictPort: true }), PortInUseError);
});

test('/api/* needs the page header, its own host and origin even with a session, and sends no CORS headers', async (t) => {
  const { port, host, daemon, page } = await servedDaemon(t);
  const own = `http://127.0.0.1:${port}`;
  const { cookie } = page;
  const session = (headers) => send(port, { method: 'POST', path: '/api/session', headers, body: { token: tokenOf(host.url) } });
  const refused = {
    'no header': await send(port, { path: '/api/timers', headers: { cookie } }),
    'cross-origin Origin': await send(port, { path: '/api/timers', headers: { ...page, origin: 'http://evil.example' } }),
    'cross-site fetch metadata': await send(port, { path: '/api/timers', headers: { ...page, 'sec-fetch-site': 'cross-site' } }),
    'another host name (DNS rebinding)': await send(port, { path: '/api/timers', headers: { ...page, host: `evil.example:${port}` } }),
    'a Host without the port': await send(port, { path: '/api/timers', headers: { ...page, host: '127.0.0.1' } }),
    'a change without Origin': await send(port, { method: 'POST', path: '/api/ops/create', headers: page, body: { timer: { kind: 'stopwatch' } } }),
    'a change from another origin': await send(port, { method: 'POST', path: '/api/ops/create', headers: { ...page, origin: 'http://localhost:1' }, body: { timer: { kind: 'stopwatch' } } }),
    'a preflight': await send(port, { method: 'OPTIONS', path: '/api/ops/create', headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-subset-timer' } }),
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
  const { port, host, daemon, page } = await servedDaemon(t);
  const token = tokenOf(host.url);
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
    'another port\'s cookie': `subset-timer-1=${session}`,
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
    'no body': { body: undefined, raw: '' },
    'null': { body: null },
    'a wrong token': { body: { token: 'not-the-token' } },
    'the start of the token': { body: { token: token.slice(0, -1) } },
    'a token that is not text': { body: { token: [token] } },
    'the session instead of the token': { body: { token: session } }
  };
  for (const [what, { body, raw }] of Object.entries(wrongTokens)) {
    const reply = await send(port, { method: 'POST', path: '/api/session', headers: { ...PAGE, origin: `http://127.0.0.1:${port}` }, body, raw });
    assert.equal(reply.status, 401, what);
    assert.equal(reply.headers['set-cookie'], undefined, what);
    assert.equal(reply.headers['x-subset-session'], undefined, what);
  }

  // The app may open the same URL again in another browser, so the token works for the whole run.
  for (const attempt of ['first', 'second']) {
    const reply = await postToken(port, token);
    assert.equal(reply.status, 204, attempt);
    assert.equal(reply.text, '', attempt);
    assert.deepEqual(reply.headers['set-cookie'][0].split('; '), [`${name}=${session}`, 'HttpOnly', 'SameSite=Strict', 'Path=/'], attempt);
  }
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
  assert.notEqual(tokenOf(first.host.url), tokenOf(second.host.url));
  assert.equal((await postToken(second.port, tokenOf(first.host.url))).status, 401);
  const borrowed = first.page.cookie.replace(`-${first.port}=`, `-${second.port}=`);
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
    globalThis.location = address(host.url);
    hashChanged();
    assert.equal(reloads, 1);
  }), 'no-session', 'without the token');
  await assert.rejects(actions.invoke('create', { timer: { kind: 'stopwatch' } }), /Open the board again/);
  assert.equal(await load(`${origin}/#token=not-the-token`), 'no-session', 'with a wrong token');
  assert.equal(globalThis.location.hash, '', 'a refused token leaves the address bar');
  assert.equal(daemon.store.timers.length, 0);

  assert.equal(await load(host.url, async (states) => {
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
  const page = await signIn(port, host.url, { host: '127.0.0.1', origin: 'http://127.0.0.1' });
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

test('a daemon that cannot be reached is a 503, and closing the host ends open streams', async (t) => {
  // No daemon is listening and this client may not start one.
  const client = createClient({ dataDir: tempDataDir(t), spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort() });
  t.after(() => host.close());
  // Signing in needs no daemon.
  const headers = await signIn(host.port, host.url);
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
    let stop;
    const stopped = new Promise((resolve) => (stop = resolve));
    const running = runCli(['serve', '--port', String(port), '--json', ...(noOpen ? ['--no-open'] : [])], {
      client,
      openUrl: (url) => opened.push(url),
      untilStopped: async () => {
        assert.equal((await send(port)).status, 200);
        await stopped;
      }
    });
    await eventually(() => opened.length > 0 || noOpen);
    stop();
    const result = await running;
    assert.equal(result.code, 0, result.stderr);
    // The process that started serve gets the URL the browser is opened on, with this run's token.
    const { url, ...rest } = result.json();
    assert.deepEqual(rest, { port });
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
    const pages = () => readdirSync(dataDir).filter((name) => name.startsWith('open-'));
    /** Runs `serve`, calls `during` once it is up, then stops it. Returns the printed link. */
    const serve = async (during) => {
      const port = await freePort();
      const result = await runCli(['serve', '--port', String(port), '--json'], { client, untilStopped: () => during(port) });
      assert.equal(result.code, 0, result.stderr);
      return result.json().url;
    };

    // The page of a killed run goes at the next start; that of a run that still serves stays, as do other files.
    const killed = spawnSync(process.execPath, ['--version']).pid;
    const kept = [`open-${process.ppid}-abcdef`, 'open-notes'];
    for (const name of [`open-${killed}-abcdef`, ...kept]) mkdirSync(join(dataDir, name));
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
      assert.equal((await postToken(port, tokenOf(given.link))).status, 204);
      await eventually(() => !existsSync(join(page, '..')));
      assert.deepEqual(pages().sort(), [...kept].sort());
    });
    assert.equal(given.link, url);
    assert.ok(given.page.startsWith(join(dataDir, 'open-')) && !given.page.includes(tokenOf(url)), given.page);

    // Without an exchange the page goes when the server stops.
    await serve(async () => assert.equal(pages().length, 3));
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
        assert.deepEqual(rest, { port });
        assert.equal(BOARD_URL.exec(url)?.[1], String(port));
        continue;
      }
      const [, address, hint] = /^Timer is at (\S+)\n(If the board did not open, stop this and run the same command with --no-open for a link\.\n)?Press Ctrl-C to stop\.\n$/.exec(stdout) ?? assert.fail(stdout);
      assert.equal(Boolean(hint), plain);
      if (plain) assert.equal(address, `http://127.0.0.1:${port}/`);
      else assert.equal(BOARD_URL.exec(address)?.[1], String(port));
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
  const killed = spawnSync(process.execPath, ['--version']).pid;
  const folder = (letter) => join(dataDir, `open-${killed}-${letter.repeat(6)}`);
  for (const directory of [folder('a'), folder('b'), outside]) mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const file of [join(folder('a'), 'open.html'), join(folder('a'), 'notes'), join(folder('b'), 'open.html'), join(outside, 'open.html'), folder('d')]) writeFileSync(file, 'x');
  symlinkSync(outside, folder('c'));
  const { PATH } = process.env;
  process.env.PATH = dataDir;
  t.after(() => { process.env.PATH = PATH; });
  const page = openingPage(dataDir);
  const before = readdirSync(dataDir);
  page.open('http://127.0.0.1:1/');
  // This run's own folder, replaced by a link.
  const own = join(dataDir, readdirSync(dataDir).find((name) => name.startsWith(`open-${process.pid}-`) && !before.includes(name)));
  renameSync(own, join(outside, 'moved'));
  symlinkSync(outside, own);
  page.remove();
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
  const built = spawnSync(process.execPath, [CLI, 'serve', '--no-open', '--port', String(busy)], { env: { ...process.env, SUBSET_TIMER_DATA_DIR: tempDataDir(t), SUBSET_TIMER_ALERTS: 'off' }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(built.status, 2, built.stderr);
});

test('the built CLI serves the board, starts the daemon for the page, and exits on Ctrl-C with a stream open', async (t) => {
  const dataDir = tempDataDir(t);
  const port = await freePort();
  const child = spawn(process.execPath, [CLI, 'serve', '--no-open', '--port', String(port)], { env: { ...process.env, SUBSET_TIMER_DATA_DIR: dataDir, SUBSET_TIMER_ALERTS: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => child.kill('SIGKILL'));
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  await eventually(() => stdout.includes('Press Ctrl-C'), 10_000);
  const [url] = /http:\S+/.exec(stdout);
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
  const status = spawnSync(process.execPath, [CLI, 'list', '--json'], { env: { ...process.env, SUBSET_TIMER_DATA_DIR: dataDir, SUBSET_TIMER_ALERTS: 'off' }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(JSON.parse(status.stdout).structuredContent.timers[0].projection.status, 'running');
});

test('the page asking an older running daemon to go back gets the message that says what to do', async (t) => {
  const { daemon, op: run } = await startTestDaemon(t);
  const { id } = (await run('start', { timer: { kind: 'stopwatch' } })).body.timer.definition;
  const client = createClient({ dataDir: await daemonBeforeBack(t, daemon), spawn: refuseSpawn });
  const host = await startWebServer({ client, webDir: WEB_DIR, port: await freePort() });
  t.after(() => host.close());
  const reply = await op(host.port, await signIn(host.port, host.url), 'back', { id });
  assert.equal(reply.status, 409);
  assert.deepEqual(reply.json, { error: { code: 'invalid_state', message: OLDER_DAEMON_MESSAGE } });
});
