// The https name without a port that a program's local page opens on, through Devroll's proxy (formerly DevFn): the
// first of a list that no other program holds. And which hosts and links belong to the page of this run.

const address = (name) => `https://${name}.localhost`;
const pause = Symbol('late');
/** Devroll names its commands as if they were installed; after an install of this program only `npx` finds them. */
const typed = (reason) => String(reason).replace(/(?<!npx )\bdevroll dev (?!attach\b)/g, 'npx devroll dev ');

/** Devroll's answer when another program holds the name. Before 0.2.0 only the text says so. */
function isHeld(name, answer) {
  if (answer.fallback !== true) return false;
  if (answer.code !== undefined) return answer.code === 'DEVFN_LOCAL_NAME_HELD';
  return String(answer.reason).startsWith(`${name}.localhost is not available: `) && answer.reason.includes(' is held by ');
}

/**
 * Asks Devroll for the first free name of `names` in front of `port`. Gives the address to use as `url`, every address
 * the page now has besides 127.0.0.1 as `urls`, why it is not the first name without a port as `reason`, the names that
 * other programs hold as `held`, and `release()`. When Devroll is not there or fails, `url` is 127.0.0.1.
 * Devroll asks its one-time setup question only in a terminal, and that answer may take its time; everything else may
 * not, because Devroll waits minutes for a lock that another of its commands holds. One limit covers all names.
 * @param {{ names: string[], port: number, signal: AbortSignal, interactive: boolean, load: () => Promise<any> }} options
 *   `load` imports `@devroll/dev/proxy/attach`, so the program that is published decides about its version.
 */
export async function attachFirstName({ names, port, signal, interactive, load }) {
  const held = [];
  const taken = () => held.map((name) => `${address(name)} is held by another program.`);
  const own = (reason) => ({
    url: `http://127.0.0.1:${port}`, urls: [], held,
    reason: [...taken(), `${address(names[held.length] ?? names.at(-1))} is not available: ${typed(reason)}`].join(' '), release: async () => {},
  });
  try {
    // Browsers leave port 80 out of Host, so the name with it would look like the name without a port.
    if (port === 80) throw new Error('it cannot be used together with port 80');
    const { attach, ensurePlainNames } = await load();
    const setup = ensurePlainNames({ app: names[0], interactive, signal });
    if (interactive) await setup;
    const limit = AbortSignal.timeout(20_000);
    const attaching = (async () => {
      const plainNames = await setup;
      for (const name of names) {
        const answer = await attach({ name, port, plainNames, signal: AbortSignal.any([signal, limit]) });
        if (!isHeld(name, answer)) return { ...answer, held, reason: [...taken(), ...(answer.reason ? [typed(answer.reason)] : [])].join(' ') || undefined };
        held.push(name);
      }
      // Every name is held: the program's own port works all the same.
      return { ...own(''), reason: taken().join(' ') };
    })();
    const late = new Promise((resolve) => { limit.addEventListener('abort', () => resolve(pause)); });
    const answer = await Promise.race([attaching, late]);
    if (answer !== pause) return answer;
    // Devroll may attach the name after all; then it is given back.
    return { ...own('Devroll did not answer within 20 seconds'), release: () => attaching.then((name) => name.release(), () => {}) };
  } catch (error) {
    return own(String(error?.message ?? error).split('\n')[0]);
  }
}

/**
 * The hosts the page is reached on, each with the one origin that belongs to it. A plain name counts only once it is
 * added, which is after Devroll has given it to this run: until then it can belong to another program.
 */
export function createHosts(port, { explicitDefaultPort = false } = {}) {
  const origins = new Map();
  const add = (url) => { const { host, origin } = new URL(url); origins.set(host, origin); };
  for (const name of ['127.0.0.1', 'localhost']) {
    add(`http://${name}:${port}`);
    if (explicitDefaultPort && port === 80) origins.set(`${name}:80`, `http://${name}`);
  }
  return { add, originOf: (host) => origins.get(host) };
}

/**
 * Another program can have had this address before and left a service worker in the browser, which would answer in the
 * place of this one. The browser asks for the worker's file again from time to time; only an answer that clears the
 * site's data removes the worker, a 404 alone does not in Chromium. For hosts of the page only.
 * @returns whether the request was such a question and is answered
 */
export function removesWorker(request, response) {
  if (request.headers['service-worker'] === undefined) return false;
  response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Clear-Site-Data': '"storage"' });
  response.end(JSON.stringify({ schemaVersion: 1, error: { code: 'not_found', message: 'Not found' } }));
  return true;
}

/** Whether `link` opens the page of a running server of the same program. Only such a link of another process is opened. */
export function isOwnLink(link, names) {
  const match = typeof link === 'string' && /^https?:\/\/[a-z\d.-]+(?::(\d{1,5}))?\/#session=[\w-]+$/.exec(link);
  if (!match) return false;
  const url = URL.parse(link);
  if (!url) return false;
  return url.protocol === 'http:' ? url.hostname === '127.0.0.1' && !!match[1] : names.some((name) => url.hostname === `${name}.localhost`);
}
