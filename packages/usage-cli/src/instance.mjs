// One `serve` per set of state files. A lock file in each state directory names the running server, and
// the server answers on a socket in its data directory, readable only by its owner, so a second `serve`
// can tell that it is alive and ask it for a link. No secret is written to disk.
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { isRecord } from '@subset.dev/local-access/state-files';

export const LOCK_NAME = 'usage-serve.lock';
// The system limit on a socket path is 104 bytes on macOS and 108 on Linux.
const MAX_SOCKET_PATH = 100;
const ANSWER_MS = 5_000;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function parseLock(text) {
  try {
    const value = JSON.parse(text);
    return isRecord(value) && Number.isInteger(value.pid) && value.pid > 0 ? value : null;
  } catch { return null; }
}

/** The running server's answer, `stopped` when nothing listens on the socket, or null when that is unknown. */
function ask(socket) {
  return new Promise((resolve) => {
    let text = '';
    const client = createConnection(socket);
    const done = (value) => { clearTimeout(timer); client.destroy(); resolve(value); };
    const timer = setTimeout(() => done(null), ANSWER_MS);
    client.setEncoding('utf8');
    client.on('connect', () => client.write('open\n'));
    client.on('data', (chunk) => { text += chunk; if (text.length > 4096) done(null); });
    client.on('end', () => { try { const value = JSON.parse(text); done(isRecord(value) ? value : null); } catch { done(null); } });
    client.on('error', (error) => done(error.code === 'ECONNREFUSED' ? 'stopped' : null));
  });
}

function processExists(pid) {
  // A lock with this process's own PID was left by an earlier process that had the same one.
  if (pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/** The server a lock names, or null when it has stopped. What cannot be decided counts as running. */
async function runningServer(text, lockFile) {
  const lock = parseLock(text);
  if (!lock) return { lockFile, pid: null, url: null, port: null, openUrl: null, details: null };
  const answer = typeof lock.socket === 'string' ? await ask(lock.socket) : null;
  if (answer === 'stopped' || (!answer && !processExists(lock.pid))) return null;
  return { lockFile, pid: lock.pid, url: answer?.url ?? lock.url ?? null, port: answer?.port ?? lock.port ?? null, openUrl: answer?.openUrl ?? null, details: lock.details, version: lock.version };
}

/** Removes a stopped server's lock, unless another starting server has replaced it meanwhile. */
async function removeStale(path, text) {
  const aside = `${path}.${randomUUID()}.old`;
  try { await rename(path, aside); } catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  const moved = await readFile(aside, 'utf8');
  if (moved !== text) await writeFile(path, moved, { mode: 0o600, flag: 'wx' }).catch(() => {});
  await rm(aside, { force: true });
}

/** Takes one directory's lock. Returns null, or the running server that holds it. */
async function lockDirectory(directory, body, staleSockets) {
  const path = join(directory, LOCK_NAME);
  let undecided = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try { await writeFile(path, body, { mode: 0o600, flag: 'wx' }); return null; }
    catch (error) { if (error?.code !== 'EEXIST') throw error; }
    let text;
    try { text = await readFile(path, 'utf8'); }
    catch (error) { if (error?.code === 'ENOENT') continue; throw error; }
    const running = await runningServer(text, path);
    if (running?.pid) return running;
    undecided = running;
    // An incomplete lock is one that is being written right now, or damaged.
    if (running) await wait(50);
    else {
      await removeStale(path, text);
      staleSockets.push(parseLock(text)?.socket);
    }
  }
  return undecided ?? { lockFile: path, pid: null, url: null, port: null, openUrl: null, details: null };
}

/**
 * Takes the lock of every state directory, or returns the server that already has one as `running`.
 * `openUrl()` makes a link that opens the dashboard; it is called once per answer, after `ready()`.
 * `version` tells a later one of another version that this one is still the old program.
 * @param {{ dataDirectory: string, directories: string[], details: Record<string, string>, version?: string, openUrl: () => string }} options
 */
export async function claimServe({ dataDirectory, directories, details, version, openUrl }) {
  const id = randomUUID();
  let address;
  let announce;
  const listening = new Promise((resolve) => { announce = resolve; });
  const all = [...new Set([dataDirectory, ...directories])];
  for (const directory of all) await mkdir(directory, { recursive: true, mode: 0o700 });

  let socket = join(dataDirectory, `usage-${id.slice(0, 8)}.sock`);
  let server = null;
  // Without a socket (Windows, or a long path) a second server can still name this one from its lock.
  if (process.platform === 'win32' || Buffer.byteLength(socket) > MAX_SOCKET_PATH) socket = null;
  else {
    server = createServer((client) => {
      client.on('error', () => {});
      client.once('data', async () => {
        await listening;
        client.end(JSON.stringify({ ...address, openUrl: openUrl() }));
      });
    });
    // The socket is created during listen(), so the mask makes it the owner's alone from the start.
    const mask = process.umask(0o177);
    let listen;
    try { listen = new Promise((resolve) => { server.on('error', () => resolve(false)); server.listen(socket, () => resolve(true)); }); }
    finally { process.umask(mask); }
    if (!(await listen)) { server = null; socket = null; }
    server?.unref();
  }

  const lock = { schemaVersion: 1, id, pid: process.pid, socket, details, version };
  const held = [];
  const staleSockets = [];
  const release = () => {
    for (const directory of held.splice(0)) {
      const path = join(directory, LOCK_NAME);
      try { if (parseLock(readFileSync(path, 'utf8'))?.id === id) rmSync(path, { force: true }); } catch { /* already gone */ }
    }
    server?.close();
    if (socket) try { rmSync(socket, { force: true }); } catch { /* already gone */ }
  };
  process.once('exit', release);
  try {
    for (const directory of all) {
      const running = await lockDirectory(directory, `${JSON.stringify(lock)}\n`, staleSockets);
      if (running) { release(); return { running }; }
      held.push(directory);
    }
    // Only once every lock is taken: a refused connection to this socket is what shows the other locks are stale.
    for (const stale of staleSockets) {
      if (typeof stale === 'string' && dirname(stale) === dataDirectory && /^usage-[0-9a-f]{8}\.sock$/.test(basename(stale))) await rm(stale, { force: true });
    }
  } catch (error) { release(); throw error; }
  return {
    running: null,
    /** Records the address people use and the port the server listens on, and starts answering. Called again when the address changes. */
    async ready(url, port) {
      address = { url, port };
      for (const directory of held) {
        const path = join(directory, LOCK_NAME);
        const temporary = `${path}.${id}.tmp`;
        await writeFile(temporary, `${JSON.stringify({ ...lock, ...address })}\n`, { mode: 0o600 });
        await rename(temporary, path);
      }
      announce();
    },
    release,
  };
}
