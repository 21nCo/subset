// Runs `subset-usage serve` from source on a free port, and calls its API with the dashboard's session.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startOnFreePort } from '../../../scripts/fixtures/serve-on-free-port.mjs';
export { linkIn } from '../../../scripts/fixtures/serve-on-free-port.mjs';

export const hostDirectory = fileURLToPath(new URL('..', import.meta.url));
/** `NODE_OPTIONS` for a `serve` without Devroll, whose address is http://127.0.0.1. */
export const noDevFn = `--import=${new URL('no-devfn.mjs', import.meta.url).href}`;
/** What the page does with the link: exchanges its nonce. Returns the response. */
export const exchange = (link, headers = {}) => {
  const { origin, hash } = new URL(link);
  return fetch(`${origin}/api/session`, {
    method: 'POST', headers: { 'X-Subset-Request': '1', Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ nonce: hash.slice('#session='.length) }),
  });
};
export const cookieOf = (response) => response.headers.get('set-cookie')?.split(';')[0];

export async function startServe(env) {
  let childEnv;
  const server = await startOnFreePort((port) => {
    childEnv = { ...env, SUBSET_USAGE_PORT: String(port) };
    for (const key of Object.keys(childEnv)) if (key.startsWith('DEVFN_')) delete childEnv[key];
    return spawn(process.execPath, ['src/server.mjs', 'serve', '--no-open'], { cwd: hostDirectory, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  });
  const base = `http://127.0.0.1:${server.port}`;
  let cookie;
  let key;
  return {
    ...server, base, env: childEnv,
    async signIn() { const opened = await exchange(server.link); cookie = cookieOf(opened); key = (await opened.json()).session; return cookie; },
    /** A request as the dashboard sends it; `extra` replaces the header and cookie, an empty `origin` leaves it out. */
    request: (path, method = 'GET', body, origin = base, extra = { 'X-Subset-Request': '1', ...(cookie ? { Cookie: cookie, 'X-Subset-Session': key } : {}) }) => fetch(`${base}${path}`, {
      method, headers: { ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined,
    }),
  };
}
