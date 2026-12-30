import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DAEMON_VERSION, createClient, pidAlive, socketRequest, startDaemon } from '../../src/daemon/index.mjs';
import { OLDER_DAEMON_MESSAGE, daemonBeforeBack, eventually, startTestDaemon, stopBeforeRemoval, stopChild, tempDataDir, within } from './helpers.mjs';

const VERSIONED_DAEMON = fileURLToPath(new URL('./versioned-daemon.mjs', import.meta.url));

/**
 * Counts the daemons a client starts, using the real spawn. Once the test ends, a daemon that is
 * still starting (as one that lost a race can be on a busy machine) is stopped before its data
 * directory is removed, so none outlives the test or writes into the directory as it goes.
 */
function countingSpawn(dataDir) {
  const children = [];
  const wrapped = (...args) => {
    const child = spawn(...args);
    const exited = new Promise((resolve) => child.once('exit', resolve));
    children.push({ child, args, exited });
    stopBeforeRemoval(dataDir, () => stopChild(child, exited));
    return child;
  };
  return { spawn: wrapped, children };
}

async function stopDaemon(client) {
  try {
    const { body } = await client.status();
    await client.shutdown();
    await eventually(() => !pidAlive(body.pid));
  } catch {
    // Already gone.
  }
}

test('a client starts a detached daemon on first use and later clients reuse it', async (t) => {
  const dataDir = tempDataDir(t);
  const spawner = countingSpawn(dataDir);
  const client = createClient({ dataDir, spawn: spawner.spawn });
  t.after(() => stopDaemon(client));

  const created = await client.op('start', { timer: { kind: 'stopwatch', name: 'Run' } });
  assert.equal(created.status, 200);
  assert.equal(spawner.children.length, 1);
  const [{ child, args }] = spawner.children;
  assert.deepEqual(args[1].slice(1), ['daemon', 'run']);
  assert.equal(args[2].detached, true);
  assert.equal(args[2].env.SUBSET_TIMER_DATA_DIR, dataDir);
  const { body: status } = await client.status();
  assert.equal(status.pid, child.pid);
  assert.notEqual(status.pid, process.pid);

  const second = createClient({ dataDir, spawn: spawner.spawn });
  const listed = await second.timers();
  assert.deepEqual(listed.body.structuredContent.timers.map((timer) => timer.definition.name), ['Run']);
  assert.equal(spawner.children.length, 1);
  assert.equal((await second.status()).body.pid, child.pid);
  assert.match(readFileSync(join(dataDir, 'daemon.log'), 'utf8'), new RegExp(`listening on .* \\(pid ${child.pid}\\)`));
});

test('clients starting at once end up on one daemon', async (t) => {
  const dataDir = tempDataDir(t);
  const spawner = countingSpawn(dataDir);
  const clients = Array.from({ length: 3 }, () => createClient({ dataDir, spawn: spawner.spawn }));
  t.after(() => stopDaemon(clients[0]));
  const replies = await Promise.all(clients.map((client) => client.op('create', { timer: { kind: 'stopwatch' } })));
  assert.deepEqual(replies.map((reply) => reply.status), [200, 200, 200]);
  const pids = await Promise.all(clients.map(async (client) => (await client.status()).body.pid));
  assert.equal(new Set(pids).size, 1);
  assert.equal((await clients[0].timers()).body.structuredContent.timers.length, 3);
});

test('a daemon that never comes up is reported as daemon_unavailable', async (t) => {
  const dataDir = tempDataDir(t);
  const failing = join(dataDir, '..', 'fails.mjs');
  writeFileSync(failing, 'process.exit(1);\n');
  const client = createClient({ dataDir, cliPath: failing, startTimeoutMs: 300 });
  const startedAt = Date.now();
  await assert.rejects(client.timers(), (error) => error.code === 'daemon_unavailable' && /did not start within 0\.3 s/.test(error.message));
  assert.ok(Date.now() - startedAt >= 300);
  assert.equal(existsSync(join(dataDir, 'daemon.sock')), false);
});

/** A spawn whose daemon never starts or exits; `started` runs in its place. */
function idleSpawn(started = () => {}) {
  return () => {
    started();
    return Object.assign(new EventEmitter(), { unref() {} });
  };
}

for (const [direction, stepMs] of [['forward', 3_600_000], ['back', -3_600_000]]) {
  test(`the start wait lasts its budget when the wall clock is set an hour ${direction} during it`, async (t) => {
    const dataDir = tempDataDir(t);
    const wallNow = Date.now;
    let offset = 0;
    t.mock.method(Date, 'now', () => wallNow() + offset);
    const client = createClient({ dataDir, spawn: idleSpawn(() => setTimeout(() => (offset = stepMs), 100)), startTimeoutMs: 600 });
    const startedAt = performance.now();
    const outcome = await within(client.timers().then(() => 'resolved', (error) => error.code), 5_000, 'the start wait to end');
    const elapsed = performance.now() - startedAt;
    assert.equal(outcome, 'daemon_unavailable');
    assert.ok(elapsed >= 600 && elapsed < 2_000, `${Math.round(elapsed)} ms`);
  });
}

test('a start that meets a socket resetting its connections, as a closing daemon does, keeps waiting for the daemon after it', async (t) => {
  const dataDir = tempDataDir(t);
  const socket = join(dataDir, 'daemon.sock');
  let resets = 0;
  const closing = createNetServer((connection) => {
    resets++;
    connection.destroy();
  });
  let next;
  const spawn = idleSpawn(() => {
    closing.listen(socket);
    // The closing daemon goes and the next one starts while the client is still waiting.
    next = new Promise((resolve) => setTimeout(() => closing.close(() => resolve(startTestDaemon(t, { dataDir }))), 400));
  });
  const client = createClient({ dataDir, spawn });
  const reply = await client.op('create', { timer: { kind: 'stopwatch', name: 'After' } });
  await next;
  assert.equal(reply.status, 200);
  assert.ok(resets >= 2, `${resets} resets`);
  assert.deepEqual((await client.timers()).body.structuredContent.timers.map((timer) => timer.definition.name), ['After']);
});

test('the event stream delivers state from a started daemon', async (t) => {
  const dataDir = tempDataDir(t);
  const client = createClient({ dataDir, spawn: countingSpawn(dataDir).spawn });
  t.after(() => stopDaemon(client));
  const received = [];
  const stream = await client.events((event) => received.push(event));
  await eventually(() => received.length === 2);
  // The stream opens with its subscriber id, which an alert handler registers with.
  assert.equal(received[0].event, 'subscriber');
  assert.match(received[0].data.subscriberId, /^[0-9a-f]{32}$/);
  received.shift();
  assert.equal(received[0].event, 'state');
  await client.op('create', { timer: { kind: 'stopwatch', name: 'Watched' } });
  await eventually(() => received.length === 2);
  assert.equal(received[1].data.structuredContent.timers[0].definition.name, 'Watched');
  stream.close();
  await stream.done;
});

test('a request that meets a daemon shutting down is run by the daemon started after it', async (t) => {
  const dataDir = tempDataDir(t);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const socket = join(dataDir, 'daemon.sock');
  const lock = join(dataDir, 'daemon.lock');
  // A daemon in its shutdown window: it still holds the lock and answers 503 daemon_unavailable.
  writeFileSync(lock, `${process.pid}\n`);
  const closing = createServer((request, response) => {
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { code: 'daemon_unavailable', message: 'The daemon is shutting down.' } }));
  });
  await new Promise((resolve) => closing.listen(socket, resolve));
  const spawner = countingSpawn(dataDir);
  const client = createClient({ dataDir, spawn: spawner.spawn });
  t.after(() => stopDaemon(client));

  const pending = client.op('create', { timer: { kind: 'stopwatch', name: 'After' } });
  // The daemon spawned meanwhile finds the lock held and exits; the old one then finishes closing.
  await eventually(() => spawner.children.length === 1 && spawner.children[0].child.exitCode !== null);
  assert.equal(spawner.children[0].child.exitCode, 3);
  await new Promise((resolve) => closing.close(resolve));
  rmSync(socket, { force: true });
  rmSync(lock);

  const reply = await pending;
  assert.equal(reply.status, 200);
  assert.equal(spawner.children.length, 2);
  assert.equal((await client.status()).body.pid, spawner.children[1].child.pid);
  assert.deepEqual((await client.timers()).body.structuredContent.timers.map((timer) => timer.definition.name), ['After']);
});

test('a start keeps waiting past its budget while a daemon finishing its sink still holds the lock, then starts the next one', async (t) => {
  const dataDir = tempDataDir(t);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = join(dataDir, 'daemon.lock');
  // A daemon that has closed its socket and is finishing its sink's plays: it holds the lock a few seconds more.
  writeFileSync(lock, `${process.pid}\n`);
  const spawner = countingSpawn(dataDir);
  const client = createClient({ dataDir, spawn: spawner.spawn, startTimeoutMs: 2_000 });
  t.after(() => stopDaemon(client));
  const started = performance.now();
  const pending = client.op('create', { timer: { kind: 'stopwatch', name: 'Later' } });
  await eventually(() => spawner.children.length === 1 && spawner.children[0].child.exitCode !== null);
  assert.equal(spawner.children[0].child.exitCode, 3);
  // It lets go after the client's 2 s budget has passed.
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, started + 3_000 - performance.now())));
  rmSync(lock);
  const reply = await pending;
  assert.equal(reply.status, 200);
  assert.ok(performance.now() - started > 3_000);
  assert.equal(spawner.children.length, 2);
});

test('a request that meets a real daemon which lost its lock is run by the daemon started after it', async (t) => {
  const dataDir = tempDataDir(t);
  const first = await startDaemon({ dataDir, log: () => {} });
  t.after(() => first.shutdown());
  const spawner = countingSpawn(dataDir);
  const client = createClient({ dataDir, spawn: spawner.spawn });
  t.after(() => stopDaemon(client));
  unlinkSync(first.paths.lock);

  const reply = await client.op('create', { timer: { kind: 'stopwatch', name: 'Moved' } });
  assert.equal(reply.status, 200);
  assert.equal(await first.closed, 1);
  assert.equal(spawner.children.length, 1);
  assert.equal((await client.status()).body.pid, spawner.children[0].child.pid);
  assert.deepEqual((await client.timers()).body.structuredContent.timers.map((timer) => timer.definition.name), ['Moved']);
});

/** Runs `versioned-daemon.mjs`: a daemon process that reports `version`, or none when it is empty. */
async function versionedDaemon(dataDir, version, ...options) {
  const child = spawn(process.execPath, [VERSIONED_DAEMON, dataDir, version, ...options], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  stopBeforeRemoval(dataDir, () => stopChild(child, exited));
  await within(once(child.stdout, 'data'), 10_000, 'the daemon to listen');
  const op = (name, input) => socketRequest(join(dataDir, 'daemon.sock'), 'POST', `/v1/ops/${name}`, input);
  return { child, exited, op };
}

for (const [label, version] of [['an older daemon', '0.0.1'], ['a daemon that reports no version', '']]) {
  test(`${label} keeps its running timer, and is replaced once no timer runs`, async (t) => {
    const dataDir = tempDataDir(t);
    const older = await versionedDaemon(dataDir, version);
    const started = await older.op('start', { timer: { kind: 'stopwatch', name: 'Run' } });
    const spawner = countingSpawn(dataDir);
    const client = createClient({ dataDir, spawn: spawner.spawn });
    t.after(() => stopDaemon(client));

    assert.equal((await client.timers()).status, 200);
    assert.equal((await client.status()).body.pid, older.child.pid);

    await older.op('pause', { id: started.body.timer.definition.id });
    assert.equal((await client.op('create', { timer: { kind: 'stopwatch', name: 'New' } })).status, 200);
    assert.equal(await within(older.exited), 0);
    assert.equal(spawner.children.length, 1);
    const { body } = await client.status();
    assert.deepEqual([body.pid, body.version], [spawner.children[0].child.pid, DAEMON_VERSION]);
    const { timers } = (await client.timers()).body.structuredContent;
    assert.deepEqual(timers.map(({ definition, runtime }) => [definition.name, runtime.status]), [['Run', 'paused'], ['New', 'idle']]);
  });
}

test('an operation a running older daemon does not know says what to do; other refusals stay as they are', async (t) => {
  const { daemon, op } = await startTestDaemon(t);
  const { id } = (await op('start', { timer: { kind: 'stopwatch', name: 'Run' } })).body.timer.definition;
  const client = createClient({ dataDir: await daemonBeforeBack(t, daemon), spawn: () => assert.fail('it started a daemon') });
  assert.deepEqual(await client.op('back', { id }), { status: 409, body: { error: { code: 'invalid_state', message: OLDER_DAEMON_MESSAGE } } });
  assert.equal((await client.op('pause', { id: 't_00000000' })).body.error.code, 'not_found');
  assert.deepEqual((await client.op('nonsense', {})).body.error, { code: 'not_found', message: 'Unknown operation nonsense.' });
  assert.equal((await client.timers()).body.structuredContent.timers.length, 1);
});

test('an older daemon is left alone while its sink plays an alert', async (t) => {
  const dataDir = tempDataDir(t);
  const older = await versionedDaemon(dataDir, '0.0.1', 'playing');
  await older.op('start', { timer: { kind: 'countdown', durationMs: 1_000, countdownTicks: false } });
  const saved = (name) => JSON.parse(readFileSync(join(dataDir, name), 'utf8'));
  await eventually(() => saved('state.json').timers[0].runtime.status === 'finished');
  assert.deepEqual(saved('plays.json').plays.map((play) => play.finished), [false]);
  const client = createClient({ dataDir, spawn: countingSpawn(dataDir).spawn });
  assert.equal((await client.timers()).status, 200);
  assert.equal((await client.status()).body.pid, older.child.pid);
});

test('an older daemon whose files cannot be read, or show an unfinished alert, is left alone', async (t) => {
  const dataDir = tempDataDir(t);
  const older = await versionedDaemon(dataDir, '0.0.1');
  const client = createClient({ dataDir, spawn: countingSpawn(dataDir).spawn });
  const files = [
    ['scheduler.json', '{'],
    ['scheduler.json', JSON.stringify({ version: 1, marks: [], handoffs: [{ alertId: 'a1' }] })],
    ['scheduler.json', JSON.stringify({ version: 1, marks: [], acknowledged: [{ alertId: 'a1' }] })],
    ['scheduler.json', JSON.stringify({ version: 1, marks: [], plays: [{ alertId: 'a1', finished: false }] })],
    ['plays.json', '{'],
    ['plays.json', JSON.stringify({ version: 1, plays: [{ alertId: 'a1', finished: false }] })]
  ];
  for (const [name, content] of files) {
    writeFileSync(join(dataDir, name), content);
    assert.equal((await client.timers()).status, 200);
    assert.equal((await client.status()).body.pid, older.child.pid, `${name}: ${content}`);
    rmSync(join(dataDir, name));
  }
});

test('a daemon that is newer, or whose version cannot be read, is left alone', async (t) => {
  for (const version of ['999.0.0', 'unreadable']) {
    const dataDir = tempDataDir(t);
    const other = await versionedDaemon(dataDir, version);
    const client = createClient({ dataDir, spawn: countingSpawn(dataDir).spawn });
    assert.equal((await client.timers()).status, 200);
    assert.equal((await client.status()).body.pid, other.child.pid, version);
  }
});

test('clients that meet an older daemon at once replace it with one daemon and lose no timer', async (t) => {
  const dataDir = tempDataDir(t);
  const older = await versionedDaemon(dataDir, '0.0.1');
  const spawner = countingSpawn(dataDir);
  const clients = Array.from({ length: 3 }, () => createClient({ dataDir, spawn: spawner.spawn }));
  t.after(() => stopDaemon(clients[0]));
  const replies = await Promise.all(clients.map((client) => client.op('create', { timer: { kind: 'stopwatch' } })));
  assert.deepEqual(replies.map((reply) => reply.status), [200, 200, 200]);
  assert.equal(await within(older.exited), 0);
  assert.equal((await clients[0].status()).body.version, DAEMON_VERSION);
  assert.equal((await clients[0].timers()).body.structuredContent.timers.length, 3);
});

test('a daemon is started in its data directory with only the variables it needs', async (t) => {
  const dataDir = tempDataDir(t);
  const started = [];
  const spawnNothing = (...args) => {
    started.push(args);
    return Object.assign(new EventEmitter(), { unref() {} });
  };
  const kept = { PATH: '/usr/bin:/bin', HOME: '/home/test', XDG_RUNTIME_DIR: '/run/user/1000', SUBSET_TIMER_ALERTS: 'off' };
  const env = { ...kept, LANG: undefined, HOST_API_TOKEN: 'test-api-token', NODE_OPTIONS: '--test-option', SUBSET_TIMER_DATA_DIR: '/elsewhere' };
  await assert.rejects(createClient({ dataDir, spawn: spawnNothing, env, startTimeoutMs: 100 }).timers(), { code: 'daemon_unavailable' });
  assert.equal(started.length, 1);
  const options = started[0][2];
  assert.equal(options.cwd, dataDir);
  assert.deepEqual(options.env, { ...kept, SUBSET_TIMER_DATA_DIR: dataDir });
});

test('a store a newer Timer saved is reported without waiting out the start, and left as it is', async (t) => {
  const dataDir = tempDataDir(t);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const state = join(dataDir, 'state.json');
  const content = JSON.stringify({ schemaVersion: 2, timers: ['from a newer version'] });
  writeFileSync(state, content);
  const spawner = countingSpawn(dataDir);
  const client = createClient({ dataDir, spawn: spawner.spawn, startTimeoutMs: 10_000 });
  await assert.rejects(client.timers(), (error) => error.code === 'daemon_unavailable' && error.cause?.code === 'store_too_new' && /saved by a newer version of Timer/.test(error.message));
  assert.equal(spawner.children.length, 1);
  assert.equal(spawner.children[0].child.exitCode, 1);
  assert.equal(readFileSync(state, 'utf8'), content);
  assert.match(readFileSync(join(dataDir, 'daemon.log'), 'utf8'), /saved by a newer version of Timer/);
});
