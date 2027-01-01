// The local web host behind `subset-timer serve`: the built board (apps/timer, copied to web/) and a
// guarded /api proxy to the daemon socket. It listens on 127.0.0.1 only and holds no timer state.
//
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { confirmBrowser } from '@subset.dev/local-access/confirm';
import { attachFirstName, createHosts } from '@subset.dev/local-access/plain-name';
import { createSession, localRequest, readJson } from '@subset.dev/local-access/session';
import { OPERATION_NAMES } from '@subset.dev/timer-core';

/** The first port `serve` tries; without `--port` it moves on to the next free one. */
export const DEFAULT_PORT = 4175;
/** How many ports after the first `serve` tries before it gives up. */
const PORT_ATTEMPTS = 20;
const MAX_BODY_BYTES = 1024 * 1024;
/** The only interface the server binds. Never `0.0.0.0` or `::`. */
const HOST = '127.0.0.1';
/** The daemon events the page receives. Alerts stay with the daemon, which plays them. */
const FORWARDED_EVENTS = new Set(['state', 'heartbeat']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};

const NO_SESSION = 'This page has no session with Timer. Open the board again from the Timer menu, or with subset timer serve.';

export const TIMER_NAMES = ['timer', 'subset-timer'];
export const PAGE_PREFIX = `timer-open-${process.pid}-`;

export class PortInUseError extends Error {
  constructor(port) {
    super(`Port ${port} is in use.`);
    this.name = 'PortInUseError';
    this.port = port;
  }
}

function json(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  response.end(text);
}

const fail = (response, status, code, message) => json(response, status, { error: { code, message } });

function readBody(request) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.pause();
        reject(Object.assign(new Error('The request body is larger than 1 MiB.'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function listenOnce(server, port) {
  return new Promise((resolveListen, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, HOST, () => {
      server.off('error', onError);
      resolveListen();
    });
  });
}

/**
 * Starts the board on 127.0.0.1. The command attaches its plain name after listening, then makes a
 * one-time link for the browser. `confirm` is the desktop callback, defaulting to the system dialog.
 */
export async function startWebServer({ client, webDir, port = DEFAULT_PORT, strictPort = false, command = 'subset timer', version, confirm = confirmBrowser }) {
  const web = await realpath(webDir);
  const directory = client.paths.dataDir;
  const session = createSession({
    directory, pagePrefix: PAGE_PREFIX, file: join(directory, 'timer-browsers.json'),
    product: 'Subset Timer', cookie: 'subset_timer', sentence: 'It can then see your timers and change them.', confirm
  });
  let hosts;
  /** Each open event stream, closed on shutdown. */
  const streams = new Set();
  const stop = new AbortController();
  let named;
  let address;

  const authorize = (signedIn) => () => {
    if (!signedIn()) throw new Error(NO_SESSION);
  };

  async function proxy(response, reply, signedIn) {
    let answer;
    try {
      answer = await reply;
    } catch (error) {
      if (response.destroyed) return;
      if (!signedIn()) return fail(response, 401, 'no_session', NO_SESSION);
      fail(response, 503, 'daemon_unavailable', error.message);
      return;
    }
    if (!signedIn()) return fail(response, 401, 'no_session', NO_SESSION);
    if (!response.destroyed) json(response, answer.status, answer.body);
  }

  /** The request's JSON body as `{ input }` (undefined for an empty body), or null once it has been refused. */
  async function readInput(request, response) {
    let text;
    try {
      text = await readBody(request);
    } catch (error) {
      response.setHeader('connection', 'close');
      response.on('finish', () => request.destroy());
      fail(response, error.status ?? 400, 'invalid_input', error.message);
      return null;
    }
    if (text.trim() === '') return { input: undefined };
    try {
      return { input: JSON.parse(text) };
    } catch {
      fail(response, 400, 'invalid_input', 'The request body is not JSON.');
      return null;
    }
  }

  async function runOp(request, response, name, signedIn) {
    const body = await readInput(request, response);
    if (!body) return;
    if (!signedIn()) return fail(response, 401, 'no_session', NO_SESSION);
    if (response.destroyed || stop.signal.aborted) return;
    await proxy(response, client.op(name, body.input, () => {
      stop.signal.throwIfAborted();
      if (response.destroyed) throw new Error('The browser connection closed.');
      if (!signedIn()) throw new Error(NO_SESSION);
    }), signedIn);
  }

  /** Relays the daemon's state and heartbeat events; the stream ends when the daemon's does. */
  async function events(request, response, signedIn) {
    let gone = false;
    response.on('close', () => {
      gone = true;
    });
    // Events that arrive before the stream is open, such as the daemon's first state, wait for it.
    const early = [];
    let send = (frame) => early.push(frame);
    let upstream;
    try {
      upstream = await client.events(({ event, data }) => {
        if (FORWARDED_EVENTS.has(event)) send(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }, authorize(signedIn));
    } catch (error) {
      if (gone) return;
      if (!signedIn()) return fail(response, 401, 'no_session', NO_SESSION);
      fail(response, 503, 'daemon_unavailable', error.message);
      return;
    }
    if (gone || !signedIn()) {
      upstream.close();
      if (!gone) fail(response, 401, 'no_session', NO_SESSION);
      return;
    }
    const entry = { response, upstream, browser: signedIn() };
    streams.add(entry);
    response.on('close', () => {
      streams.delete(entry);
      upstream.close();
    });
    void upstream.done.then(() => response.end());
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive' });
    // The first write sends the headers too, even when the daemon takes time to send the first frame.
    // WebKit can hold back part of a body written separately from the headers.
    // While the page has not read a frame, only the latest state waits; a heartbeat is dropped.
    let waiting = false;
    let latest = null;
    const write = (frame) => {
      if (response.write(frame)) return;
      waiting = true;
      response.once('drain', () => {
        waiting = false;
        const next = latest;
        latest = null;
        if (next && signedIn()) write(next);
      });
    };
    send = (frame) => {
      if (!signedIn()) { response.end(); return; }
      if (!waiting) write(frame);
      else if (frame.startsWith('event: state\n')) latest = frame;
    };
    for (const frame of early) send(frame);
  }

  const routes = {
    '/api/timers': { GET: (request, response, signedIn) => proxy(response, client.timers(authorize(signedIn)), signedIn) },
    '/api/presets': { GET: (request, response, signedIn) => proxy(response, client.presets(authorize(signedIn)), signedIn) },
    '/api/events': { GET: events }
  };

  async function api(request, response, pathname, signedIn) {
    if (pathname.startsWith('/api/ops/')) {
      let name;
      try {
        name = decodeURIComponent(pathname.slice('/api/ops/'.length));
      } catch {
        name = null;
      }
      if (!OPERATION_NAMES.includes(name)) return fail(response, 404, 'not_found', 'No such operation.');
      if (request.method !== 'POST') return methodNotAllowed(response, ['POST']);
      return runOp(request, response, name, signedIn);
    }
    const route = Object.hasOwn(routes, pathname) ? routes[pathname] : null;
    if (!route) return fail(response, 404, 'not_found', 'No such route.');
    if (!Object.hasOwn(route, request.method)) return methodNotAllowed(response, Object.keys(route));
    return route[request.method](request, response, signedIn);
  }

  function methodNotAllowed(response, allowed) {
    response.setHeader('allow', allowed.join(', '));
    fail(response, 405, 'method_not_allowed', `Use ${allowed.join(' or ')}.`);
  }

  async function staticFile(request, response, pathname) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('allow', 'GET, HEAD');
      response.writeHead(405).end();
      return;
    }
    let relative;
    try {
      relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      relative = null;
    }
    const target = relative === null || relative.includes('\0') ? null : resolve(web, `.${relative}`);
    if (!target || !target.startsWith(web + sep)) {
      response.writeHead(404).end();
      return;
    }
    let body;
    try {
      const file = await realpath(target);
      if (!file.startsWith(web + sep) || file.startsWith(data + sep)) { response.writeHead(404).end(); return; }
      body = await readFile(file);
    } catch {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream', 'content-length': body.length });
    response.end(request.method === 'HEAD' ? undefined : body);
  }

  async function handle(request, response) {
    const caller = localRequest(request, response, hosts);
    if (!caller) return;
    const { path, origin, ownOrigin, https, api: isApi } = caller;
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    if (path === '/api' || isApi) {
      if (request.method !== 'GET' && origin !== ownOrigin) { response.writeHead(403).end(); return; }
      if (path === '/api/session' && request.method !== 'POST') return methodNotAllowed(response, ['POST']);
      const signedIn = () => session.signedIn(request, https, port);
      try {
        if (await session.handle(request, response, caller, { port, command, version, json })) return;
        const browser = signedIn();
        if (!browser) return fail(response, 401, 'no_session', NO_SESSION);
        const readBody = async () => {
          const value = await readJson(request);
          if (!signedIn()) throw new Error(NO_SESSION);
          return value;
        };
        const onRemove = (removed) => {
          for (const entry of streams) if (removed.includes(entry.browser)) entry.response.end();
        };
        if (await session.manageBrowsers(request, response, caller, { browser, json, readBody, onRemove })) return;
      } catch (error) {
        if (error?.message === NO_SESSION) return fail(response, 401, 'no_session', NO_SESSION);
        if (['Expected a JSON request.', 'Request is too large.', 'Invalid JSON request.', 'Invalid settings.', 'This browser cannot remove itself.'].includes(error?.message)) {
          return fail(response, 400, 'invalid_input', error.message);
        }
        throw error;
      }
      return api(request, response, path, signedIn);
    }
    return staticFile(request, response, path);
  }

  const data = await realpath(directory).catch(() => resolve(directory));
  if (`${data}${sep}`.startsWith(web + sep)) {
    throw new Error('The Timer data folder must be outside the web folder.');
  }
  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) fail(response, 500, 'internal', 'The Timer web host failed to handle the request.');
      else response.destroy();
    });
  });

  for (let attempt = 0; ; attempt++) {
    try {
      await listenOnce(server, port);
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      if (strictPort || attempt + 1 >= PORT_ATTEMPTS || port >= 65_535) throw new PortInUseError(port);
      port++;
    }
  }

  hosts = createHosts(port, { explicitDefaultPort: true });
  address = `http://${HOST}:${port}`;

  async function attachName({ interactive, load }) {
    named ??= attachFirstName({ names: TIMER_NAMES, port, signal: stop.signal, interactive, load });
    const { url, urls, reason } = await named;
    for (const item of urls) if (item.startsWith('https:')) hosts.add(item);
    if (url.startsWith('https:')) address = url;
    return reason;
  }

  let closing = null;
  function close() {
    if (closing) return closing;
    stop.abort();
    session.requests.close();
    const closed = new Promise((resolveClose) => {
      server.close(() => resolveClose());
      for (const { response, upstream } of streams) {
        upstream.close();
        response.end();
      }
      streams.clear();
      // Browser keep-alive connections would otherwise hold the server open.
      server.closeAllConnections();
    });
    closing = Promise.all([closed, named?.then((name) => name.release()), session.browsers.close()]);
    return closing;
  }

  return { port, signal: stop.signal, get address() { return address; }, openingUrl: () => session.openingUrl(address), attachName, server, close };
}
