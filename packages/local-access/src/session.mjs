import { browserName, cookieName, createBrowsers, createRequests, outlivesProgram } from './browsers.mjs';
import { createLinks } from './links.mjs';
import { removeOpeningPages } from './opening-page.mjs';
import { removesWorker } from './plain-name.mjs';

export async function readJson(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('Expected a JSON request.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes <= 8192) chunks.push(chunk);
  }
  // The rest is read but not kept: a request that is left in the middle can lose its answer.
  if (bytes > 8192) throw new Error('Request is too large.');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Invalid JSON request.'); }
}

/** Validate the caller before handling dashboard traffic. The app can recognize an old address when no host matches. */
export function localRequest(request, response, hosts, unknownHost) {
  const host = request.headers.host;
  const ownOrigin = hosts?.originOf(host);
  if (!ownOrigin) {
    if (unknownHost) unknownHost(host);
    else response.writeHead(403).end();
    return null;
  }
  if (removesWorker(request, response)) return null;
  const origin = request.headers.origin;
  if (origin && origin !== ownOrigin) { response.writeHead(403).end(); return null; }
  const { pathname: path, searchParams } = new URL(request.url ?? '/', `http://${host}`);
  // The page's own header cannot be sent cross-origin without a CORS preflight this server never approves.
  const api = path.startsWith('/api/');
  if (api && (request.headers['x-subset-request'] !== '1' || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site']))) {
    response.writeHead(403).end(); return null;
  }
  return { path, searchParams, api, origin, ownOrigin, https: ownOrigin.startsWith('https:') };
}

/** Links, browser grants and the access routes for one running local page. */
export function createSession({ directory, file, pagePrefix, product, cookie: cookieBase, sentence, confirm }) {
  const links = createLinks();
  const browsers = createBrowsers({ file, cookie: cookieBase });
  const requests = createRequests({ confirm: (asked) => confirm({ product, sentence, ...asked }) });
  const systems = { darwin: 'mac', win32: 'windows' };
  const system = systems[process.platform] ?? 'linux';

  // Devroll's `settingsAccess` holds only for the moment of its answer, so it is not kept: whatever comes to rely on it
  // has to ask Devroll again right before. Until then no browser outlives the program.
  const mayLast = (https) => outlivesProgram({ https });
  /** Lets a browser in: its cookie goes to the browser, and its page key is returned for the page. */
  async function letIn(request, response, https, port) {
    const name = browserName(request.headers);
    const { cookie, key, lasting } = await browsers.add({ name, https, lasting: mayLast(https) });
    // 400 days is the longest that browsers keep a cookie.
    response.setHeader('Set-Cookie', `${cookieName(cookieBase, https, port)}=${cookie}; HttpOnly; ${https ? 'Secure; ' : ''}SameSite=Strict; Path=/${lasting ? '; Max-Age=34560000' : ''}`);
    return key;
  }

  const signedIn = (request, https, port) =>
    browsers.accepts(request.headers.cookie, request.headers['x-subset-session'], { https, port, name: browserName(request.headers) });

  async function handle(request, response, { path, origin, ownOrigin, https }, { port, command, version, json }) {
    // A browser that is allowed already stays the one it is, also when another of its tabs was let in meanwhile.
    const letBrowserIn = () => (signedIn(request, https, port) ? request.headers['x-subset-session'] : letIn(request, response, https, port));
    if (path === '/api/session' && request.method === 'POST') {
      if (origin !== ownOrigin) { response.writeHead(403).end(); return true; }
      const nonce = (await readJson(request))?.nonce;
      if (!links.use(nonce)) { json(response, 401, { error: 'This link was already used.' }); return true; }
      removeOpeningPages(directory, pagePrefix, nonce);
      json(response, 200, { session: await letBrowserIn() }); return true;
    }
    if (path === '/api/access' && request.method === 'GET') {
      json(response, 200, { browser: browserName(request.headers), command, platform: system, version }); return true;
    }
    const askMatch = path.match(/^\/api\/browser-request(?:\/([\da-f-]{36})(\/show)?)?$/);
    if (askMatch) {
      if (request.method !== 'GET' && origin !== ownOrigin) { response.writeHead(403).end(); return true; }
      const [, id, again] = askMatch;
      const sent = request.headers['x-subset-browser-request'];
      if (!id) {
        if (request.method !== 'POST') { response.writeHead(405).end(); return true; }
        await readJson(request);
        const asked = requests.open({ name: browserName(request.headers) });
        json(response, asked.id ? 201 : asked.state === 'full' ? 409 : 429, asked); return true;
      }
      if (request.method === 'DELETE' && !again) { json(response, requests.cancel(id, sent) ? 200 : 404, {}); return true; }
      if (request.method !== (again ? 'POST' : 'GET')) { response.writeHead(405).end(); return true; }
      const answer = again ? requests.show(id, sent) : requests.answer(id, sent);
      if (!answer) { json(response, 404, { error: 'The request was not found.' }); return true; }
      json(response, 200, !again && answer.state === 'yes' ? { state: 'yes', session: await letBrowserIn() } : answer); return true;
    }
    return false;
  }

  async function manageBrowsers(request, response, { path, https, origin, ownOrigin }, { browser, json, readBody, settled, onRemove }) {
    if (!browser || !path.startsWith('/api/browsers')) return false;
    if (path === '/api/browsers' && request.method === 'GET') {
      json(response, 200, { browsers: browsers.list().map((item) => ({ ...item, current: item.id === browser })), lasting: mayLast(https), update: false }); return true;
    }
    if (request.method !== 'GET' && origin !== ownOrigin) { response.writeHead(403).end(); return true; }
    const browserMatch = path.match(/^\/api\/browsers(?:\/([\da-f-]{36}))?$/);
    if (browserMatch && request.method === 'DELETE') {
      const [, id] = browserMatch;
      if (!id && (await readBody())?.confirmation !== 'others') throw new Error('Invalid settings.');
      if (id === browser) throw new Error('This browser cannot remove itself.');
      const removed = await browsers.remove(id ? [id] : browsers.list().map((item) => item.id).filter((item) => item !== browser), settled);
      onRemove?.(removed);
      json(response, 200, { removed }); return true;
    }
    if (path === '/api/browsers/restore' && request.method === 'POST') {
      const ids = (await readBody())?.ids;
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new Error('Invalid settings.');
      json(response, 200, { restored: await browsers.restore(ids) }); return true;
    }
    return false;
  }

  return {
    openingUrl: (address) => `${address}/#session=${links.nonce()}`,
    browsers, requests, mayLast, signedIn, handle, manageBrowsers,
  };
}
