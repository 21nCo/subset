// SET-337, SET-366: `serve` opens on https://usage.localhost through Devroll, or on https://subset-usage.localhost while
// another program holds that name. A fake @devroll/dev/proxy/attach stands in for
// Devroll, so no test starts its proxy, asks for anything or changes this computer.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const hostDirectory = fileURLToPath(new URL('..', import.meta.url));
const NAME = 'usage.localhost';
const SECOND = 'subset-usage.localhost';

// The fake answers as FAKE_DEVFN says and appends each call to FAKE_DEVFN_LOG.
const FAKE = `
import { appendFileSync } from 'node:fs';
import { request } from 'node:http';
const mode = process.env.FAKE_DEVFN;
const log = (call, options) => appendFileSync(process.env.FAKE_DEVFN_LOG, JSON.stringify({ call, ...options }) + '\\n');
// As Devroll before it answers: it asks for the page on the bare name through its proxy, and gives up without an answer.
const probe = (host, port) => new Promise((resolve, reject) => {
  const asked = request({ host: '127.0.0.1', port, path: '/', headers: { Host: host }, timeout: 3000 }, (response) => { response.resume(); log('probe', { host, status: response.statusCode }); resolve(); });
  asked.on('timeout', () => asked.destroy(new Error('the page did not answer the health check')));
  asked.on('error', reject);
  asked.end();
});
export async function ensurePlainNames({ signal, ...options }) {
  log('ensurePlainNames', options);
  if (mode === 'slow-setup') await new Promise((resolve) => setTimeout(resolve, 1500));
  return mode === 'declined' ? { ready: false, reason: 'Plain names are turned off. To use a plain name, run: devroll dev setup' } : { ready: true };
}
export async function attach({ signal, ...options }) {
  log('attach', options);
  const release = async () => { log('release'); if (mode === 'release-fails') throw new Error('read-only'); };
  if (signal.aborted) throw new Error('cancelled before starting');
  if (mode === 'throws') throw new Error('the proxy broke\\nwith a second line');
  if (mode === 'stuck') {
    // As Devroll while its proxy starts: the abort does not end it, and the name is attached after all.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    log('attached');
    return { url: 'https://${NAME}', urls: ['https://${NAME}'], release };
  }
  if (mode === 'pending') {
    process.stdout.write('attaching\\n');
    const alive = setInterval(() => {}, 1000);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    clearInterval(alive);
    log('cancelled');
    throw new Error('cancelled');
  }
  const name = options.name + '.localhost';
  const own = 'http://' + name + ':' + options.port;
  if (!options.plainNames.ready) return { url: own, urls: [own], fallback: true, reason: options.plainNames.reason, release };
  const heldNames = { held: ['usage'], 'held-old': ['usage'], 'held-both': ['usage', 'subset-usage'] }[mode] ?? [];
  // Before Devroll 0.2.0 the answer had no code.
  const code = mode === 'held-old' ? {} : { code: 'DEVFN_LOCAL_NAME_HELD' };
  if (heldNames.includes(options.name)) return { url: own, urls: [own], fallback: true, reason: name + ' is not available: ' + name + ' is held by attach process pid 4242.', ...code, release };
  await probe(name, options.port);
  const direct = 'https://' + name + ':8443';
  if (mode === 'no-443') return { url: direct, urls: [direct], reason: "Port 443 does not reach Devroll's proxy. To leave the port out, run: devroll dev forward-443 install", release };
  // A Devroll that says how others reach its settings; the published one says nothing yet.
  const settingsAccess = process.env.FAKE_ACCESS ? { settingsAccess: process.env.FAKE_ACCESS } : {};
  return { url: 'https://' + name, urls: ['https://' + name, direct], release, ...settingsAccess };
}
`;
const hooks = (fake) => `export async function resolve(specifier, context, next) {
  if (specifier !== '@devroll/dev/proxy/attach') return next(specifier, context);
  if (process.env.FAKE_DEVFN === 'missing') throw Object.assign(new Error("Cannot find package '@devroll/dev'"), { code: 'ERR_MODULE_NOT_FOUND' });
  return { url: ${JSON.stringify(fake)}, shortCircuit: true };
}`;

async function sandbox(t, mode) {
  const root = await mkdtemp(join(tmpdir(), 'su-name-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const web = join(root, 'web');
  const home = join(root, 'home');
  await Promise.all([mkdir(web), mkdir(home)]);
  await writeFile(join(web, 'index.html'), '<!doctype html><title>Usage</title>');
  await writeFile(join(root, 'fake.mjs'), FAKE);
  await writeFile(join(root, 'hooks.mjs'), hooks(pathToFileURL(join(root, 'fake.mjs')).href));
  await writeFile(join(root, 'preload.mjs'), `import { register } from 'node:module';
register(${JSON.stringify(pathToFileURL(join(root, 'hooks.mjs')).href)});
if (process.env.FAKE_TTY) process.stdout.isTTY = true;
if (process.env.FAKE_LIMIT) {
  const { timeout } = AbortSignal;
  AbortSignal.timeout = () => timeout.call(AbortSignal, Number(process.env.FAKE_LIMIT));
}
`);
  const log = join(root, 'devfn.log');
  await writeFile(log, '');
  const env = { ...process.env, HOME: home, FAKE_DEVFN: mode, FAKE_DEVFN_LOG: log, SUBSET_USAGE_DATA_DIR: join(root, 'data'), SUBSET_USAGE_PROFILES_FILE: join(root, 'profiles.json'), SUBSET_USAGE_WEB_DIR: web, CLAUDE_CONFIG_DIR: join(root, 'claude') };
  // The real package is used without a mode; nothing of this computer's Devroll may reach it.
  for (const key of Object.keys(env)) if (/^(?:DEVFN_|XDG_|SUBSET_USAGE_PORT$|SUBSET_COMMAND$)/.test(key)) delete env[key];
  env.XDG_DATA_HOME = env.XDG_STATE_HOME = home;
  const args = mode ? ['--import', pathToFileURL(join(root, 'preload.mjs')).href, 'src/server.mjs'] : ['src/server.mjs'];
  return { env, home, args, calls: async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
}

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

/** Runs `serve --no-open` until it prints `until`; `stop` ends it and gives its exit code. */
async function serve(t, mode, { until = '#session=', extra = {} } = {}) {
  const box = await sandbox(t, mode);
  const port = await freePort();
  const child = spawn(process.execPath, [...box.args, 'serve', '--no-open', '--port', String(port)], { cwd: hostDirectory, env: { ...box.env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  t.after(async () => { child.kill('SIGKILL'); await closed; });
  const output = { stdout: '', stderr: '' };
  child.stderr.on('data', (data) => { output.stderr += data; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`serve did not print ${until}: ${JSON.stringify(output)}`)), 15000);
    child.stdout.on('data', (data) => { output.stdout += data; if (output.stdout.includes(until)) { clearTimeout(timer); resolve(); } });
    child.once('close', () => { clearTimeout(timer); reject(new Error(`serve ended early: ${JSON.stringify(output)}`)); });
  });
  // The session of the printed link, as the dashboard page sends it once `signIn` has exchanged the link.
  let session = {};
  const ask = (path, { host = `127.0.0.1:${port}`, origin, method = 'GET', body, headers = session } = {}) => new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method, headers: { Host: host, 'X-Subset-Request': '1', ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (response) => {
      let text = '';
      response.on('data', (data) => { text += data; });
      response.on('end', () => resolve(Object.assign(response, { text })));
    });
    request.on('error', reject);
    request.end(body);
  });
  const link = () => /^Open (\S+)$/m.exec(output.stdout)?.[1];
  const exchange = (opening = link()) => {
    const { host, origin, hash } = new URL(opening);
    return ask('/api/session', { host, origin, method: 'POST', body: JSON.stringify({ nonce: hash.slice('#session='.length) }) });
  };
  const signIn = async () => {
    const response = await exchange();
    session = { Cookie: response.headers['set-cookie'][0].split(';')[0], 'X-Subset-Session': JSON.parse(response.text).session };
    return session;
  };
  return { ...box, port, child, output, ask, link, exchange, signIn, status: async (...args) => (await ask(...args)).statusCode, stop: async (signal = 'SIGTERM') => { child.kill(signal); return (await closed)[0]; } };
}

test('serve prints the address without a port, passes Devroll its port and releases the name when stopped', async (t) => {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const run = await serve(t, 'plain');
    assert.equal(run.output.stdout, `Subset usage listening on https://${NAME}\nPress Ctrl-C to stop.\nOpen ${run.link()}\n`);
    const started = [{ call: 'ensurePlainNames', app: 'usage', interactive: false }, { call: 'attach', name: 'usage', port: run.port, plainNames: { ready: true } }, { call: 'probe', host: NAME, status: 403 }];
    assert.deepEqual(await run.calls(), started);
    assert.equal(await run.stop(signal), 0);
    assert.deepEqual(await run.calls(), [...started, { call: 'release' }]);
  }
});

test('serve lets Devroll ask only when stdout is a terminal', async (t) => {
  const run = await serve(t, 'plain', { extra: { FAKE_TTY: '1' } });
  assert.equal((await run.calls())[0].interactive, true);
});

test('serve prints the address Devroll falls back to with its reason', async (t) => {
  const cases = {
    declined: (port) => `http://127.0.0.1:${port}\nPlain names are turned off. To use a plain name, run: npx devroll dev setup`,
    held: () => `https://${SECOND}\nhttps://${NAME} is held by another program.`,
    'held-old': () => `https://${SECOND}\nhttps://${NAME} is held by another program.`,
    'held-both': (port) => `http://127.0.0.1:${port}\nhttps://${NAME} is held by another program. https://${SECOND} is held by another program.`,
    'no-443': () => `https://${NAME}:8443\nPort 443 does not reach Devroll's proxy. To leave the port out, run: npx devroll dev forward-443 install`,
  };
  for (const [mode, expected] of Object.entries(cases)) {
    const run = await serve(t, mode);
    assert.equal(run.output.stdout, `Subset usage listening on ${expected(run.port)}\nPress Ctrl-C to stop.\nOpen ${run.link()}\n`);
    await run.signIn();
    const { host, origin } = new URL(expected(run.port).split('\n')[0]);
    assert.equal(await run.status('/', { host }), 200);
    assert.equal(await run.status('/api/preferences', { host, origin }), 200);
    // Only the name that this run got is the dashboard's.
    for (const other of [NAME, SECOND]) if (other !== new URL(origin).hostname) for (const at of [other, `${other}:8443`, `${other}:${run.port}`]) assert.equal(await run.status('/', { host: at }), 403, `${mode} ${at}`);
    assert.equal(await run.stop(), 0);
  }
});

test('serve uses 127.0.0.1 when Devroll throws or is not there', async (t) => {
  for (const [mode, message] of [['throws', 'the proxy broke'], ['missing', "Cannot find package '@devroll/dev'"]]) {
    const run = await serve(t, mode);
    assert.equal(run.output.stdout, `Subset usage listening on http://127.0.0.1:${run.port}\nhttps://${NAME} is not available: ${message}\nPress Ctrl-C to stop.\nOpen ${run.link()}\n`);
    assert.equal(await run.status('/'), 200);
    assert.equal(await run.stop(), 0);
  }
});

test('each accepted host goes with its own origin, and every other host is refused', async (t) => {
  const run = await serve(t, 'plain');
  const secure = await run.signIn();
  const { port } = run;
  // A sign-in on the https name is none over http, and the other way round.
  const again = spawnSync(process.execPath, [...run.args, 'serve', '--no-open'], { cwd: hostDirectory, env: run.env, encoding: 'utf8', timeout: 15000 });
  const opened = await run.exchange(`http://127.0.0.1:${port}/#session=${/#session=(\S+)/.exec(again.stdout)[1]}`);
  const plain = { Cookie: opened.headers['set-cookie'][0].split(';')[0], 'X-Subset-Session': JSON.parse(opened.text).session };
  const session = (origin) => origin.startsWith('https:') ? secure : plain;
  const other = port === 65535 ? port - 1 : port + 1;
  const pairs = [
    [`127.0.0.1:${port}`, `http://127.0.0.1:${port}`],
    [`localhost:${port}`, `http://localhost:${port}`],
    [NAME, `https://${NAME}`],
    [`${NAME}:8443`, `https://${NAME}:8443`],
  ];
  const rename = (host, origin, headers = secure) => run.status('/api/preferences', { host, origin, headers, method: 'PUT', body: '{"localCredentials":false}' });
  const foreign = ['http://evil.example', `https://evil.localhost`, `http://${NAME}`, `https://${NAME}:${port}`, `http://${NAME}:8443`, `http://${NAME}:${other}`, 'null'];
  for (const [host, own] of pairs) {
    assert.equal(await run.status('/', { host }), 200, host);
    assert.equal(await run.status('/api/preferences', { host, origin: own, headers: session(own) }), 200, host);
    assert.equal(await run.status('/api/preferences', { host, origin: own, headers: session(own) === plain ? secure : plain }), 401, host);
    assert.equal(await rename(host, own, session(own)), 200, host);
    assert.equal(await rename(host, undefined, session(own)), 403, `${host} without an origin`);
    // An accepted origin of another address does not count either.
    for (const origin of [...foreign, ...pairs.map(([, item]) => item).filter((item) => item !== own)]) {
      assert.equal(await run.status('/', { host, origin }), 403, `${host} from ${origin}`);
      assert.equal(await rename(host, origin), 403, `change on ${host} from ${origin}`);
    }
  }
  for (const host of ['evil.localhost', `evil.localhost:${port}`, 'localhost', '127.0.0.1', `localhost:${other}`, `${NAME}:${port}`, `${NAME}:${other}`, SECOND, `${SECOND}:8443`, `a.${NAME}`, `${NAME}.evil.example`]) {
    assert.equal(await run.status('/', { host }), 403, host);
    assert.equal(await run.status('/', { host, origin: `http://${host}` }), 403, host);
    assert.equal(await run.status('/', { host, origin: `https://${host}` }), 403, host);
  }
  const policy = (await run.ask('/?embedded=1', { host: NAME })).headers['content-security-policy'];
  // 'self' covers the name while this server has it; another holder of the name may not frame the dashboard.
  assert.equal(policy.split('; ').at(-1), "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*");
  assert.equal((await run.ask('/', { host: NAME })).headers['content-security-policy'].split('; ').at(-1), "frame-ancestors 'self'");
});

test('stopping serve while Devroll is still attaching cancels the attach and prints no address', async (t) => {
  const run = await serve(t, 'pending', { until: 'attaching' });
  assert.equal(await run.status('/'), 200);
  assert.equal(await run.stop('SIGINT'), 0);
  assert.equal((await run.calls()).at(-1).call, 'cancelled');
  assert.equal(run.output.stdout, 'attaching\n');
});

test('serve gives up on a Devroll that does not answer, and still releases a name attached late', async (t) => {
  for (const mode of ['pending', 'stuck']) {
    const run = await serve(t, mode, { extra: { FAKE_LIMIT: '200' } });
    const printed = `Subset usage listening on http://127.0.0.1:${run.port}\nhttps://${NAME} is not available: `;
    assert.ok(run.output.stdout.replace('attaching\n', '').startsWith(printed), run.output.stdout);
    assert.equal(await run.status('/'), 200);
    assert.match(run.output.stdout, /Devroll did not answer within 20 seconds/);
    assert.equal(await run.stop(), 0);
    assert.deepEqual((await run.calls()).slice(2).map(({ call }) => call), mode === 'stuck' ? ['attached', 'release'] : ['cancelled']);
  }
});

test('the limit covers the setup checks of Devroll, but not its question in a terminal', async (t) => {
  const silent = await serve(t, 'slow-setup', { extra: { FAKE_LIMIT: '200' } });
  assert.ok(silent.output.stdout.startsWith(`Subset usage listening on http://127.0.0.1:${silent.port}\nhttps://${NAME} is not available: Devroll did not answer within 20 seconds\n`), silent.output.stdout);
  assert.equal(await silent.stop(), 0);
  assert.ok(!(await silent.calls()).some(({ call }) => call === 'release'));
  const terminal = await serve(t, 'slow-setup', { extra: { FAKE_LIMIT: '200', FAKE_TTY: '1' } });
  assert.ok(terminal.output.stdout.startsWith(`Subset usage listening on https://${NAME}\n`), terminal.output.stdout);
});

test('serve says so and exits with 1 when the name cannot be released', async (t) => {
  const run = await serve(t, 'release-fails');
  assert.equal(await run.stop(), 1);
  assert.match(run.output.stderr, /^Could not release the name of the dashboard;/);
});

test('status and collect attach no name', async (t) => {
  const box = await sandbox(t, 'plain');
  const run = (...args) => spawnSync(process.execPath, [...box.args, ...args], { cwd: hostDirectory, env: box.env, input: '{}', encoding: 'utf8', timeout: 15000 });
  assert.ok(Array.isArray(JSON.parse(run('status').stdout).accounts));
  assert.match(run('collect', '--account', 'none').stderr, /^Could not collect this account quota snapshot/);
  assert.deepEqual(await box.calls(), []);
});

test('the published Devroll package asks nothing and changes nothing without a terminal', async (t) => {
  const run = await serve(t, undefined);
  const [first, reason] = run.output.stdout.split('\n');
  assert.equal(first, `Subset usage listening on http://127.0.0.1:${run.port}`);
  assert.match(reason, /^Plain names are not /);
  assert.equal(run.output.stderr, '');
  assert.equal(await run.stop(), 0);
  assert.deepEqual(await readdir(run.home), []);
});

test('the opening link has the https name, and 127.0.0.1 instead of the name over http', async (t) => {
  for (const [mode, base] of [['plain', () => `https://${NAME}`], ['no-443', () => `https://${NAME}:8443`], ['held', () => `https://${SECOND}`], ['held-both', (port) => `http://127.0.0.1:${port}`], ['throws', (port) => `http://127.0.0.1:${port}`]]) {
    const run = await serve(t, mode);
    assert.match(run.link(), /\/#session=[\w-]{43}$/);
    assert.equal(run.link().split('/#')[0], base(run.port));
    assert.equal((await run.exchange(`${run.link()}x`)).statusCode, 401);
    const opened = await run.exchange();
    assert.equal(opened.statusCode, 200);
    const cookie = base(run.port).startsWith('https:') ? '__Host-subset_usage=[\\w-]{43}; HttpOnly; Secure' : `subset_usage_${run.port}=[\\w-]{43}; HttpOnly`;
    assert.match(opened.headers['set-cookie'][0], new RegExp(`^${cookie}; SameSite=Strict; Path=/$`));
    assert.equal((await run.exchange()).statusCode, 401, 'a link works once');
    assert.equal(await run.stop(), 0);
  }
});

test('on the plain name every API route needs the cookie and the key, and the exchange its own host and origin', async (t) => {
  const run = await serve(t, 'plain');
  const at = { host: NAME, origin: `https://${NAME}` };
  const nonce = JSON.stringify({ nonce: run.link().split('#session=')[1] });
  for (const wrong of [{ host: 'evil.localhost' }, { origin: 'https://evil.example' }, { origin: `http://${NAME}` }, { origin: `http://127.0.0.1:${run.port}` }, { origin: undefined }]) {
    assert.equal(await run.status('/api/session', { ...at, ...wrong, method: 'POST', body: nonce }), 403, JSON.stringify(wrong));
  }
  const session = await run.signIn();
  const { Cookie, 'X-Subset-Session': key } = session;
  const routes = [['GET', '/api/status'], ['GET', '/api/profiles'], ['GET', '/api/preferences'], ['GET', '/api/history'], ['GET', '/api/stored-logins'], ['PUT', '/api/preferences', '{"localCredentials":true}'], ['DELETE', '/api/history']];
  for (const [method, path, body] of routes) {
    for (const headers of [{}, { Cookie }, { 'X-Subset-Session': key }, { Cookie, 'X-Subset-Session': 'forged' }]) {
      assert.equal(await run.status(path, { ...at, method, body, headers }), 401, `${method} ${path}`);
    }
  }
  assert.equal(await run.status('/api/preferences', at), 200);
});

test('a second serve opens the plain name, and compares --port with the port behind it', async (t) => {
  const run = await serve(t, 'plain');
  const second = (...args) => spawnSync(process.execPath, [...run.args, 'serve', '--no-open', ...args], { cwd: hostDirectory, env: run.env, encoding: 'utf8', timeout: 15000 });
  const running = `Subset usage is already running at https://${NAME} (PID ${run.child.pid})`;
  for (const args of [[], ['--port', String(run.port)]]) {
    const again = second(...args);
    assert.equal(again.status, 0, again.stderr);
    const link = /^Open (https:\/\/\S+)$/m.exec(again.stdout)[1];
    assert.equal(again.stdout, `${running}.\nOpen ${link}\n`);
    assert.equal((await run.exchange(link)).statusCode, 200);
  }
  for (const port of [run.port === 65535 ? run.port - 1 : run.port + 1, 443]) {
    const other = second('--port', String(port));
    assert.equal(other.status, 1);
    assert.ok(other.stderr.startsWith(running), other.stderr);
    assert.equal(other.stdout, '');
  }
  assert.equal((await run.calls()).filter(({ call }) => call === 'attach').length, 1, 'only the running server has the name');
});

test('the http address of 0.4 is still refused, with one fixed page that names the new address', async (t) => {
  const run = await serve(t, 'declined');
  const old = `${SECOND}:${run.port}`;
  const now = `http://127.0.0.1:${run.port}`;
  const page = await run.ask('/', { host: old, headers: {} });
  assert.equal(page.statusCode, 403);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.match(page.headers['content-security-policy'], /^default-src 'none'/);
  assert.equal(page.headers['set-cookie'], undefined);
  assert.deepEqual([...page.text.matchAll(/(?:href|src|action)="([^"]*)"/g)].map(([, link]) => link), [now]);
  assert.doesNotMatch(page.text, /session|<script/i);
  // Nothing of the request comes back, also not for a browser that is signed in.
  await run.signIn();
  for (const path of ['/?x=%3Cb%3E', '/index.html', '/favicon.svg', '/other#session=a']) assert.equal((await run.ask(path, { host: old })).text, page.text, path);
  // Only for this name with this port, and never for the API or a change.
  for (const [path, options] of [['/', { host: SECOND }], ['/', { host: `${SECOND}:1` }], ['/', { host: `${NAME}:${run.port}` }], ['/', { host: `x.${old}` }], ['/', { host: `${old}.example` }],
    ['/api/status', { host: old }], ['/api/access', { host: old }], ['/', { host: old, method: 'POST', body: '{}' }]]) {
    const refused = await run.ask(path, options);
    assert.deepEqual([refused.statusCode, refused.text], [403, ''], `${options.host} ${path}`);
  }
});

test('while Devroll is still asked, a second serve already gets a link to 127.0.0.1', async (t) => {
  const run = await serve(t, 'pending', { until: 'attaching' });
  const again = spawnSync(process.execPath, [...run.args, 'serve', '--no-open'], { cwd: hostDirectory, env: run.env, encoding: 'utf8', timeout: 15000 });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, new RegExp(`^Open http://127\\.0\\.0\\.1:${run.port}/#session=[\\w-]{43}$`, 'm'));
});

test('stopping releases the name, the locks and the socket, and the next serve starts', async (t) => {
  const run = await serve(t, 'plain');
  assert.equal(await run.stop(), 0);
  assert.equal((await run.calls()).filter(({ call }) => call === 'release').length, 1);
  const left = [...await readdir(run.env.SUBSET_USAGE_DATA_DIR), ...await readdir(join(run.home, '..'))].filter((name) => /usage-(?:serve|open)|\.sock$/.test(name));
  assert.deepEqual(left, []);
  const next = spawn(process.execPath, [...run.args, 'serve', '--no-open', '--port', String(run.port)], { cwd: hostDirectory, env: run.env, stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(next, 'close');
  t.after(async () => { next.kill('SIGKILL'); await closed; });
  assert.match(String((await once(next.stdout, 'data'))[0]), new RegExp(`^Subset usage listening on https://${NAME}\n`));
});

test('an allowed browser has to ask again after a new start, and nothing about it is on disk', async (t) => {
  const at = { host: NAME, origin: `https://${NAME}` };
  const run = await serve(t, 'plain', { extra: { FAKE_ACCESS: 'owner' } });
  const opened = await run.exchange();
  assert.match(opened.headers['set-cookie'][0], /^__Host-subset_usage=[\w-]{43}; HttpOnly; Secure; SameSite=Strict; Path=\/$/);
  const headers = { Cookie: opened.headers['set-cookie'][0].split(';')[0], 'X-Subset-Session': JSON.parse(opened.text).session };
  assert.equal(await run.status('/api/preferences', { ...at, headers }), 200);
  const { lasting, update } = JSON.parse((await run.ask('/api/browsers', { ...at, headers })).text);
  assert.deepEqual([lasting, update], [false, false]);
  assert.equal(await run.stop(), 0);
  assert.ok(!(await readdir(run.env.SUBSET_USAGE_DATA_DIR)).includes('usage-browsers.json'));
  const next = spawn(process.execPath, [...run.args, 'serve', '--no-open', '--port', String(run.port)], { cwd: hostDirectory, env: { ...run.env, FAKE_ACCESS: 'owner' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(next, 'close');
  t.after(async () => { next.kill('SIGKILL'); await closed; });
  let text = '';
  for await (const data of next.stdout) { text += data; if (text.includes('#session=')) break; }
  assert.equal(await run.status('/api/preferences', { ...at, headers }), 401);
});
