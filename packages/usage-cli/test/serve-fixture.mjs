// Runs `subset-usage serve` from source on a free port, and calls its API with the dashboard's session.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

export const hostDirectory = fileURLToPath(new URL('..', import.meta.url));
/** `NODE_OPTIONS` for a `serve` without Devroll, whose address is http://127.0.0.1. */
export const noDevFn = `--import=${new URL('no-devfn.mjs', import.meta.url).href}`;
/** The one-time link `serve --no-open` prints. */
export const linkIn = (output) => /^Open (http:\/\/127\.0\.0\.1:\d+\/#session=[\w-]{43})$/m.exec(output)?.[1];

async function freePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

/** What the page does with the link: exchanges its nonce. Returns the response. */
export const exchange = (link, headers = {}) => {
  const { origin, hash } = new URL(link);
  return fetch(`${origin}/api/session`, {
    method: 'POST', headers: { 'X-Subset-Request': '1', Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ nonce: hash.slice('#session='.length) }),
  });
};
export const cookieOf = (response) => response.headers.get('set-cookie')?.split(';')[0];

export async function startServe(env) {
  // The reserved port is released before the server binds; retry with a fresh one if another process takes it.
  for (let attempt = 0; ; attempt++) {
    const port = await freePort();
    const childEnv = { ...env, SUBSET_USAGE_PORT: String(port) };
    for (const key of Object.keys(childEnv)) if (key.startsWith('DEVFN_')) delete childEnv[key];
    const child = spawn(process.execPath, ['src/server.mjs', 'serve', '--no-open'], { cwd: hostDirectory, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = once(child, 'exit');
    let stdout = '';
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Server did not become ready. ${stderr}`)); }, 10_000);
      child.stdout.on('data', (data) => { stdout += data; if (linkIn(stdout)) { clearTimeout(timer); resolve(true); } });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      // 'close' fires after stderr is fully read, so the port-in-use message is seen.
      child.once('close', () => { clearTimeout(timer); if (/in use/.test(stderr) && attempt < 3) resolve(false); else reject(new Error(`Server exited before readiness. ${stderr}`)); });
    });
    if (!ready) continue;
    const base = `http://127.0.0.1:${port}`;
    const link = linkIn(stdout);
    let cookie;
    let key;
    return {
      child, port, base, link, env: childEnv, stdout: () => stdout, stderr: () => stderr,
      async signIn() { const opened = await exchange(link); cookie = cookieOf(opened); key = (await opened.json()).session; return cookie; },
      /** A request as the dashboard sends it; `extra` replaces the header and cookie, an empty `origin` leaves it out. */
      request: (path, method = 'GET', body, origin = base, extra = { 'X-Subset-Request': '1', ...(cookie ? { Cookie: cookie, 'X-Subset-Session': key } : {}) }) => fetch(`${base}${path}`, {
        method, headers: { ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined,
      }),
      async stop(signal = 'SIGTERM') { child.kill(signal); await exited; },
    };
  }
}
