import { spawn as nodeSpawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, renameSync, statSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { OPERATION_NAMES } from '@subset.dev/timer-core';
import { holderAlive, readLock } from './lock.mjs';
import { daemonPaths, ensureDataDir, resolveDataDir } from './paths.mjs';
import { StoreTooNewError, refuseNewerStore } from './store.mjs';
import { DAEMON_VERSION, isOlderVersion } from './version.mjs';

/** How long a client waits for a daemon it started to open its socket. */
export const START_TIMEOUT_MS = 3_000;
/**
 * How much longer it waits while a live process holds `daemon.lock`: a daemon shutting down keeps
 * it until requests already being handled answer (1 s) and its sink finishes what it is playing
 * (`SINK_DRAIN_MS`, 5 s).
 */
export const LOCKED_START_EXTRA_MS = 6_000;
const POLL_MS = 50;
/** A daemon that exits without opening its socket is spawned again at most this often per start. */
const MAX_SPAWNS = 3;
const MAX_LOG_BYTES = 1024 * 1024;
/** How long each question about a daemon's version and timers may take before the client leaves that daemon alone. */
const VERSION_CHECK_MS = 2_000;
/**
 * The only variables a started daemon gets from its client's environment, as it outlives the client
 * and must not keep, say, an MCP host's secrets: what Node.js and the system tools read (`PATH` finds
 * the Linux alert commands), what `notify-send` and `paplay` need to reach the desktop session, and
 * the alerts setting. DaemonLauncher.swift has the macOS part of this list.
 */
const DAEMON_ENV = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TZ', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'LC_TIME', '__CF_USER_TEXT_ENCODING',
  'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY',
  'PULSE_SERVER', 'PULSE_COOKIE', 'PULSE_RUNTIME_PATH', 'PULSE_SINK',
  'SUBSET_TIMER_ALERTS'
];
/** Runs `daemon run` when no CLI path is given (SET-77 passes its own `cli.mjs`). */
export const DEFAULT_DAEMON_ENTRY = fileURLToPath(new URL('./main.mjs', import.meta.url));

export class DaemonUnavailableError extends Error {
  constructor(message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'DaemonUnavailableError';
    this.code = 'daemon_unavailable';
  }
}

/** A socket error that means no daemon is listening, so starting one may help. */
export function isNotListening(error) {
  return error?.code === 'ENOENT' || error?.code === 'ECONNREFUSED';
}

/** The reply of a daemon that is shutting down: it did not run the request, and a new daemon will. */
function isShuttingDown(reply) {
  return reply.status === 503 && reply.body?.error?.code === 'daemon_unavailable';
}

class ShuttingDownError extends Error {
  constructor() {
    super('The daemon is shutting down.');
    this.code = 'daemon_shutting_down';
  }
}

/**
 * Connects to `socketPath` with `onError` listening from the start: a connect that fails at once (an
 * over-long path is EINVAL) emits its error before `http.request` attaches a listener, which would
 * otherwise be an uncaught 'error' event.
 */
function connectTo(socketPath, onError) {
  return () => createConnection(socketPath).on('error', onError);
}

/**
 * One HTTP/1.1 request over the Unix socket. Resolves `{ status, body }` with the JSON body
 * parsed; rejects with the socket error (for example `ENOENT` or `ECONNREFUSED`).
 */
export function socketRequest(socketPath, method, path, body, { timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const headers = text === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) };
    const request = httpRequest({ createConnection: connectTo(socketPath, reject), method, path, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ status: response.statusCode, body: raw ? JSON.parse(raw) : null });
        } catch (error) {
          reject(new DaemonUnavailableError('The daemon sent a reply that is not JSON.', error));
        }
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(Object.assign(new Error('The daemon did not answer in time.'), { code: 'ETIMEDOUT' })));
    request.on('error', reject);
    request.end(text);
  });
}

/** Parses a server-sent event stream, calling `onEvent({ event, data })` with `data` parsed as JSON. */
function parseEvents(onEvent) {
  let buffer = '';
  return (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = 'message';
      const data = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) event = line.slice(7);
        else if (line.startsWith('data: ')) data.push(line.slice(6));
      }
      if (!data.length) continue;
      let parsed;
      try {
        parsed = JSON.parse(data.join('\n'));
      } catch {
        continue;
      }
      onEvent({ event, data: parsed });
    }
  };
}

/**
 * `reply` to operation `name`, unless the daemon does not know an operation this version has. That daemon is an
 * older one an update left running because a timer runs (see `retireOlder`), so the reply says what to do.
 */
function explainOlderDaemon(name, reply) {
  if (reply.status !== 404 || !OPERATION_NAMES.includes(name) || reply.body?.error?.message !== `Unknown operation ${name}.`) return reply;
  const message = `An older version of Timer is still running and cannot do "${name}". The update takes effect when no timer runs: pause the running timers or let them finish, then try again.`;
  return { status: 409, body: { error: { code: 'invalid_state', message } } };
}

function checked(reply) {
  if (reply && typeof reply.status === 'number' && isShuttingDown(reply)) throw new ShuttingDownError();
  return reply;
}

function unavailable(error) {
  if (error instanceof DaemonUnavailableError) return error;
  return new DaemonUnavailableError(`The Timer daemon is unavailable: ${error.message}`, error);
}

/** Resolves once the stream ends, closes or fails. */
function streamDone(response) {
  return new Promise((settle) => {
    for (const name of ['end', 'close', 'error']) response.on(name, settle);
  });
}

/** Opens `/v1/events`, resolving `{ close, done }` once the daemon accepts the stream. */
function openEventStream(socketPath, onEvent) {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({ createConnection: connectTo(socketPath, reject), method: 'GET', path: '/v1/events' }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(response.statusCode === 503 ? new ShuttingDownError() : new DaemonUnavailableError(`The daemon refused the event stream (HTTP ${response.statusCode}).`));
        return;
      }
      response.setEncoding('utf8');
      const done = streamDone(response);
      response.on('data', parseEvents(onEvent));
      resolve({ close: () => outgoing.destroy(), done });
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

/** Opens the daemon log for a spawned daemon's output, keeping one previous log of up to 1 MiB. */
function openDaemonLog(logPath) {
  try {
    if (statSync(logPath).size > MAX_LOG_BYTES) renameSync(logPath, `${logPath}.1`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return openSync(logPath, 'a', 0o600);
}

/** The entries of `env` a daemon may keep, and its data directory. */
function daemonEnvironment(env, dataDir) {
  const kept = DAEMON_ENV.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]);
  return { ...Object.fromEntries(kept), SUBSET_TIMER_DATA_DIR: dataDir };
}

/**
 * Whether the files of the daemon at `paths` show no alert waiting for, held by or playing in its
 * handler or its sink. Throws when one cannot be read.
 */
function noAlertPlaying(paths) {
  const read = (path) => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  };
  const [scheduler, journal] = [read(paths.scheduler), read(paths.plays)];
  const none = (list) => list === undefined || (Array.isArray(list) && list.length === 0);
  const finished = (list) => list === undefined || (Array.isArray(list) && list.every((play) => play?.finished === true));
  return none(scheduler.handoffs) && none(scheduler.acknowledged) && finished(scheduler.plays) && finished(journal.plays);
}

/**
 * A client of the per-user daemon. Each call connects to `daemon.sock`; when the socket is missing
 * or refuses, the client spawns `node <cliPath> daemon run` detached and unreferenced, waits up to
 * `START_TIMEOUT_MS` for the socket (and up to `LOCKED_START_EXTRA_MS` more while a live process
 * still holds `daemon.lock`, such as a daemon shutting down), and otherwise rejects with `DaemonUnavailableError`
 * (`code: 'daemon_unavailable'`). Before each call, a daemon older than `version` is replaced while
 * it is idle (see `retireOlder`). `monotonic` (milliseconds, `performance.now` by default) times that wait.
 */
export function createClient({
  dataDir = resolveDataDir(),
  cliPath = DEFAULT_DAEMON_ENTRY,
  execPath = process.execPath,
  env = process.env,
  spawn = nodeSpawn,
  startTimeoutMs = START_TIMEOUT_MS,
  version = DAEMON_VERSION,
  monotonic = () => performance.now()
} = {}) {
  const paths = daemonPaths(dataDir);
  let starting = null;
  let retiring = null;

  /** Spawns `daemon run`. Resolves the child's state: `exited` turns true when it ends. */
  function spawnDaemon() {
    ensureDataDir(dataDir);
    const logFd = openDaemonLog(paths.log);
    const state = { exited: false };
    try {
      const child = spawn(execPath, [cliPath, 'daemon', 'run'], {
        detached: true,
        stdio: ['ignore', logFd, logFd],
        cwd: dataDir,
        env: daemonEnvironment(env, resolvePath(dataDir))
      });
      // A failed spawn surfaces as the socket never appearing.
      child.on('error', () => {
        state.exited = true;
      });
      child.on('exit', () => {
        state.exited = true;
      });
      child.unref();
    } finally {
      closeSync(logFd);
    }
    return state;
  }

  /**
   * True while a live process holds `daemon.lock`, such as a daemon that is still shutting down. A
   * lock is never seen before its pid is in it, so one without a valid pid is stale, as is one whose
   * pid now belongs to a process born otherwise.
   */
  function lockHeld() {
    try {
      return holderAlive(readLock(paths.lock));
    } catch {
      return false;
    }
  }

  /** The `StoreTooNewError` a started daemon refuses `state.json` with, or null. */
  function newerStore() {
    try {
      refuseNewerStore(JSON.parse(readFileSync(paths.state, 'utf8')));
    } catch (error) {
      if (error instanceof StoreTooNewError) return error;
    }
    return null;
  }

  /**
   * Spawns a daemon and waits for its socket. A daemon that was shutting down when this began makes
   * the new one exit with "already running"; once the old one has released the lock, it spawns again.
   */
  async function startDaemon() {
    const spawnOrFail = () => {
      try {
        return spawnDaemon();
      } catch (error) {
        throw new DaemonUnavailableError(`Could not start the Timer daemon: ${error.message}`, error);
      }
    };
    let child = spawnOrFail();
    let spawns = 1;
    // Measured on a monotonic clock, so setting the wall clock neither cuts the wait short nor stretches it.
    let deadline = monotonic() + startTimeoutMs;
    const latest = deadline + LOCKED_START_EXTRA_MS;
    let lastError;
    while (monotonic() < deadline) {
      await sleep(POLL_MS);
      try {
        const reply = await socketRequest(paths.socket, 'GET', '/v1/daemon', undefined, { timeoutMs: Math.max(1, deadline - monotonic()) });
        if (!isShuttingDown(reply)) return;
        lastError = new ShuttingDownError();
      } catch (error) {
        // The probe only reads, so any failure (a reset or broken pipe from a daemon closing as well
        // as no socket) is retried until the deadline.
        lastError = error;
      }
      // No daemon of this version starts on a newer store, so waiting longer would change nothing.
      const refused = child.exited && !lockHeld() ? newerStore() : null;
      if (refused) throw new DaemonUnavailableError(refused.message, refused);
      if (child.exited && spawns < MAX_SPAWNS && !lockHeld()) {
        child = spawnOrFail();
        spawns++;
        // A daemon spawned once the one shutting down let go of the lock gets the whole budget.
        deadline = Math.max(deadline, Math.min(latest, monotonic() + startTimeoutMs));
      } else if (deadline - monotonic() <= POLL_MS && lockHeld()) {
        // A live process still holds the lock, such as a daemon finishing its sink: keep waiting.
        deadline = Math.min(latest, monotonic() + 2 * POLL_MS);
      }
    }
    throw new DaemonUnavailableError(`The Timer daemon did not start within ${startTimeoutMs / 1000} s.`, lastError);
  }

  /** Makes sure a daemon is listening, starting one at most once for concurrent calls. */
  async function ensureDaemon() {
    starting ??= startDaemon().finally(() => {
      starting = null;
    });
    return starting;
  }

  /**
   * Whether the daemon runs no timer and plays no alert. A timer whose time is up counts as running
   * until the daemon has recorded its alert, so the timers are read before the files.
   */
  async function isIdle() {
    const { status, body } = await socketRequest(paths.socket, 'GET', '/v1/timers', undefined, { timeoutMs: VERSION_CHECK_MS });
    const stopped = ({ runtime }) => typeof runtime.status === 'string' && runtime.status !== 'running';
    return status === 200 && body.structuredContent.timers.every(stopped) && noAlertPlaying(paths);
  }

  /**
   * Stops a listening daemon older than `version`, such as one an update left in memory, once it is
   * idle, and waits for it to go, so the call that follows starts this version's. It is stopped by a
   * signal to the process that both answered and holds `daemon.lock`, as a shutdown request could
   * reach the daemon another client has just started in its place. Anything that cannot be told leaves
   * the daemon running, and the call that follows reports what is wrong with it.
   */
  async function retireOlder() {
    try {
      const { status, body } = await socketRequest(paths.socket, 'GET', '/v1/daemon', undefined, { timeoutMs: VERSION_CHECK_MS });
      if (status !== 200 || !isOlderVersion(body.version, version) || !(await isIdle())) return;
      const holdsLock = () => {
        const holder = readLock(paths.lock);
        return holder?.pid === body.pid && holderAlive(holder);
      };
      if (body.pid === process.pid || !holdsLock()) return;
      process.kill(body.pid, 'SIGTERM');
      const deadline = monotonic() + START_TIMEOUT_MS;
      while (monotonic() < deadline && holdsLock()) await sleep(POLL_MS);
    } catch {
      // Not listening, gone meanwhile, or not telling: see above.
    }
  }

  /**
   * Runs `attempt`, starting a daemon first when none is listening, the one there is shutting down,
   * or it was an older one that is idle. Check permission at each dispatch after those waits.
   */
  async function withDaemon(attempt, authorize) {
    retiring ??= retireOlder().finally(() => {
      retiring = null;
    });
    await retiring;
    authorize?.();
    try {
      return checked(await attempt());
    } catch (error) {
      if (!isNotListening(error) && !(error instanceof ShuttingDownError)) throw unavailable(error);
    }
    await ensureDaemon();
    authorize?.();
    try {
      return checked(await attempt());
    } catch (error) {
      throw unavailable(error);
    }
  }

  /** `{ status, body }` for one request, starting the daemon if needed. */
  const request = (method, path, body, authorize) => withDaemon(() => socketRequest(paths.socket, method, path, body), authorize);

  /**
   * Subscribes to `/v1/events`. Resolves once connected with `{ close, done }`; `done` settles
   * when the stream ends.
   */
  function events(onEvent, authorize) {
    return withDaemon(() => openEventStream(paths.socket, onEvent), authorize);
  }

  return {
    paths,
    request,
    events,
    ensureDaemon: () => withDaemon(() => socketRequest(paths.socket, 'GET', '/v1/daemon')),
    timers: (authorize) => request('GET', '/v1/timers', undefined, authorize),
    presets: (authorize) => request('GET', '/v1/presets', undefined, authorize),
    op: async (name, input, authorize) => explainOlderDaemon(name, await request('POST', `/v1/ops/${encodeURIComponent(name)}`, input ?? {}, authorize)),
    status: () => socketRequest(paths.socket, 'GET', '/v1/daemon'),
    shutdown: () => socketRequest(paths.socket, 'POST', '/v1/shutdown')
  };
}
