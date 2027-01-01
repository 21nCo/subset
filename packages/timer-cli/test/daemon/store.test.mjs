import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { emptyStore, runOperation } from '@subset.dev/timer-core';
import { createFakeClock, createStateStore, daemonPaths, startDaemon } from '../../src/daemon/index.mjs';
import { startTestDaemon, tempDataDir } from './helpers.mjs';

const NOW = Date.UTC(2026, 0, 1);

function storeIn(t) {
  const dataDir = tempDataDir(t);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const logs = [];
  const paths = daemonPaths(dataDir);
  return { paths, logs, stateStore: createStateStore(paths, { log: (message) => logs.push(message), now: () => NOW }) };
}

function storeWithTimer(name) {
  const outcome = runOperation('create', emptyStore(), { timer: { kind: 'stopwatch', name } }, NOW);
  assert.equal(outcome.ok, true);
  return outcome.store;
}

test('a saved store reads back, written with mode 0600 and no temp file left', (t) => {
  const { paths, stateStore } = storeIn(t);
  assert.deepEqual(stateStore.load(), emptyStore());
  const store = storeWithTimer('One');
  stateStore.save(store);
  assert.deepEqual(stateStore.load(), store);
  assert.equal(statSync(paths.state).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(paths.dataDir), ['state.json']);
});

test('a crash between the write and the rename keeps the previous store', (t) => {
  const { paths, stateStore } = storeIn(t);
  const before = storeWithTimer('Before');
  stateStore.save(before);
  // A separate process writes a new store and dies just before its rename, as in a crash.
  const storeModule = new URL('../../src/daemon/store.mjs', import.meta.url).href;
  const script = `
    import * as fs from 'node:fs';
    import { writeFileAtomic } from ${JSON.stringify(storeModule)};
    const crashing = { ...fs, renameSync: () => process.exit(9) };
    writeFileAtomic(${JSON.stringify(paths.state)}, '{"partial":', { fs: crashing });
  `;
  const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', script]);
  assert.equal(crashed.status, 9, crashed.stderr.toString());
  const leftovers = readdirSync(paths.dataDir).filter((name) => name.endsWith('.tmp'));
  assert.equal(leftovers.length, 1);
  assert.equal(readFileSync(join(paths.dataDir, leftovers[0]), 'utf8'), '{"partial":');

  assert.deepEqual(stateStore.load(), before);
  assert.deepEqual(readdirSync(paths.dataDir), ['state.json']);
});

for (const [label, content] of [
  ['invalid JSON', '{"schemaVersion": 1, "timers": ['],
  ['an empty file', ''],
  ['a store that fails validation', JSON.stringify({ schemaVersion: 1, idSequence: -1, timers: [], presets: [] })],
  ['a store without a numeric schema version', JSON.stringify({ schemaVersion: '2', idSequence: 0, timers: [], presets: [] })]
]) {
  test(`${label} is moved aside to state.corrupt-<ts>.json and the store starts empty`, (t) => {
    const { paths, stateStore, logs } = storeIn(t);
    writeFileSync(paths.state, content);
    assert.deepEqual(stateStore.load(), emptyStore());
    assert.equal(existsSync(paths.state), false);
    assert.equal(readFileSync(join(paths.dataDir, `state.corrupt-${NOW}.json`), 'utf8'), content);
    assert.equal(logs.length, 1);
    assert.match(logs[0], new RegExp(`moved it to state\\.corrupt-${NOW}\\.json`));
  });
}

test('a store with a newer schema version is refused as store_too_new and left as it is, and the daemon does not start', async (t) => {
  const { paths, stateStore, logs } = storeIn(t);
  const content = JSON.stringify({ schemaVersion: 2, idSequence: 0, timers: [], presets: [], added: true });
  writeFileSync(paths.state, content);
  assert.throws(() => stateStore.load(), { name: 'StoreTooNewError', code: 'store_too_new' });
  await assert.rejects(startDaemon({ dataDir: paths.dataDir, log: (message) => logs.push(message) }), { code: 'store_too_new' });
  assert.equal(readFileSync(paths.state, 'utf8'), content);
  // The refused daemon let go of its lock and never bound a socket.
  assert.deepEqual(readdirSync(paths.dataDir), ['state.json']);
  assert.deepEqual(logs, []);
});

test('a second corrupt file in the same millisecond does not overwrite the first', (t) => {
  const { paths, stateStore } = storeIn(t);
  writeFileSync(paths.state, 'first');
  stateStore.load();
  writeFileSync(paths.state, 'second');
  stateStore.load();
  assert.equal(readFileSync(join(paths.dataDir, `state.corrupt-${NOW}.json`), 'utf8'), 'first');
  assert.equal(readFileSync(join(paths.dataDir, `state.corrupt-${NOW}-1.json`), 'utf8'), 'second');
});

test('the daemon starts empty from a corrupt state file and logs the move', async (t) => {
  const dataDir = tempDataDir(t);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, 'state.json'), 'not json');
  const { call, logs } = await startTestDaemon(t, { dataDir });
  const { body } = await call('GET', '/v1/timers');
  assert.deepEqual(body.structuredContent.timers, []);
  assert.ok(logs.some((line) => /state\.json could not be read .*moved it to state\.corrupt-\d+\.json/.test(line)));
  assert.ok(readdirSync(dataDir).some((name) => /^state\.corrupt-\d+\.json$/.test(name)));
});

test('scheduler marks read back; an unreadable or older file is ignored', (t) => {
  const { paths, stateStore } = storeIn(t);
  assert.equal(stateStore.loadMarks(), null);
  writeFileSync(paths.scheduler, '{');
  assert.equal(stateStore.loadMarks(), null);
  writeFileSync(paths.scheduler, JSON.stringify({ checkedThrough: NOW }));
  assert.equal(stateStore.loadMarks(), null);
  const marks = [{ timerId: 't_00000001', startedAt: NOW, base: 0, through: NOW + 5_000 }];
  stateStore.saveMarks(marks);
  assert.deepEqual(stateStore.loadMarks(), marks);
  assert.deepEqual(stateStore.loadAlerts(), { handoffs: [], acknowledged: [], plays: [] });
});

test('alert handoffs, acknowledgements and a carried play journal are saved with the marks and read back; malformed ones are dropped', (t) => {
  const { paths, stateStore } = storeIn(t);
  assert.deepEqual(stateStore.loadAlerts(), { handoffs: [], acknowledged: [], plays: [] });
  const marks = [{ timerId: 't_00000001', startedAt: NOW, base: 0, through: NOW + 5_000 }];
  const handoff = { alertId: 'a1', alert: { timerId: 't_00000001', kind: 'finish', at: NOW + 5_000 }, timer: { id: 't_00000001', name: 'Egg', sound: false }, played: ['notification'] };
  const acknowledged = { ...handoff, alertId: 'a0', subscriberId: 's1', started: { 'sound:0': { pid: 7, birth: 'ps-y', boot: 'b1', app: true } } };
  const play = { ...handoff, alertId: 'a9', keys: ['t_00000001:finish:5000'], played: ['sound:0'], running: { 'sound:1': { pid: 42, birth: 'ps-x', boot: null } }, finished: false };
  stateStore.saveMarks(marks, { handoffs: [handoff], acknowledged: [acknowledged], plays: [play] });
  assert.deepEqual([stateStore.loadMarks(), stateStore.loadAlerts()], [marks, { handoffs: [handoff], acknowledged: [acknowledged], plays: [play] }]);
  writeFileSync(
    paths.scheduler,
    JSON.stringify({
      version: 1,
      marks,
      handoffs: [handoff, { alertId: 'a2' }, { alertId: 3, alert: handoff.alert, timer: handoff.timer }, { ...handoff, played: ['Glass'] }, null],
      acknowledged: [
        acknowledged,
        { alertId: 'a3' },
        { ...acknowledged, alertId: 4 },
        { alertId: 'a5', subscriberId: 's1' },
        { ...acknowledged, played: 'notification' },
        { ...acknowledged, started: { 'sound:0': { pid: 7, birth: null, boot: null, app: 'yes' } } },
        { ...acknowledged, started: [] },
        null
      ],
      plays: [
        play,
        { ...play, finished: undefined },
        { ...play, running: { 'sound:1': { pid: 0, birth: null, boot: null } } },
        { ...play, running: { 'sound:1': { pid: 42 } } },
        { ...play, running: { Glass: { pid: 42, birth: null, boot: null } } },
        { ...play, keys: [1] }
      ]
    })
  );
  assert.deepEqual(stateStore.loadAlerts(), { handoffs: [handoff], acknowledged: [acknowledged], plays: [play] });
  stateStore.saveMarks(marks);
  assert.deepEqual(JSON.parse(readFileSync(paths.scheduler, 'utf8')), { version: 1, marks });
});

test('the play journal and the parts handlers finished or started that it alone holds are saved to plays.json and read back; malformed ones are dropped', (t) => {
  const { paths, stateStore } = storeIn(t);
  assert.deepEqual(stateStore.loadPlays(), { plays: [], progress: [] });
  const play = { alertId: 'a9', alert: { timerId: 't_00000001', kind: 'finish', at: NOW }, timer: { id: 't_00000001', name: 'Egg' }, keys: [], played: [], finished: false };
  const progress = { alertId: 'a0', played: ['notification'] };
  const started = { alertId: 'a2', played: [], started: { 'sound:0': { pid: 42, birth: 'b', boot: 'x', app: true } } };
  stateStore.savePlays([play], [progress, started]);
  assert.deepEqual(stateStore.loadPlays(), { plays: [play], progress: [progress, started] });
  stateStore.savePlays([play]);
  assert.deepEqual(JSON.parse(readFileSync(paths.plays, 'utf8')), { version: 1, plays: [play] });
  writeFileSync(paths.plays, JSON.stringify({ version: 1, plays: [play, { alertId: 'a8' }], progress: [progress, { alertId: 'a1', played: ['Glass'] }, { played: [] }, null, { ...started, started: { Glass: started.started['sound:0'] } }, { ...started, started: { 'sound:0': { pid: 0 } } }] }));
  assert.deepEqual(stateStore.loadPlays(), { plays: [play], progress: [progress] });
  writeFileSync(paths.plays, '{');
  assert.deepEqual(stateStore.loadPlays(), { plays: [], progress: [] });
});

test('a directory fsync that fails after the rename keeps the new file and is logged, not thrown', (t) => {
  const { paths, logs } = storeIn(t);
  const fs = {
    ...nodeFs,
    fsyncSync(fd) {
      if (nodeFs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
      return nodeFs.fsyncSync(fd);
    }
  };
  const stateStore = createStateStore(paths, { fs, log: (message) => logs.push(message), now: () => NOW });
  const store = storeWithTimer('Kept');
  stateStore.save(store);
  assert.deepEqual(JSON.parse(readFileSync(paths.state, 'utf8')), store);
  assert.ok(logs.some((line) => /^state\.json was replaced, but its directory could not be synced: EIO/.test(line)));
});

/** A file system whose write(2) takes at most 5 bytes, and none at all after `capacity` bytes. */
function shortWritingFs(capacity = Infinity) {
  let taken = 0;
  return {
    ...nodeFs,
    writeSync(fd, data, offset = 0, length) {
      const buffer = typeof data === 'string' ? Buffer.from(data) : data;
      length ??= buffer.length - offset;
      const count = Math.min(5, length, capacity - taken);
      taken += count;
      return count > 0 ? nodeFs.writeSync(fd, buffer, offset, count) : 0;
    }
  };
}

test('a write the file system takes a few bytes at a time is completed', (t) => {
  const { paths, logs } = storeIn(t);
  const stateStore = createStateStore(paths, { fs: shortWritingFs(), log: (message) => logs.push(message), now: () => NOW });
  const store = storeWithTimer('Whole');
  stateStore.save(store);
  assert.deepEqual(stateStore.load(), store);
  const marks = [{ timerId: 't_00000001', startedAt: NOW, base: 0, through: NOW + 5_000 }];
  stateStore.saveMarks(marks);
  assert.deepEqual(stateStore.loadMarks(), marks);
});

test('a write the full disk cuts short throws and leaves the previous file and no temp file', (t) => {
  const { paths, logs } = storeIn(t);
  const before = storeWithTimer('Before');
  createStateStore(paths, { now: () => NOW }).save(before);
  const stateStore = createStateStore(paths, { fs: shortWritingFs(12), log: (message) => logs.push(message), now: () => NOW });
  assert.throws(() => stateStore.save(storeWithTimer('After')), { code: 'EIO' });
  assert.throws(() => stateStore.saveMarks([{ timerId: 't_00000001', startedAt: NOW, base: 0, through: NOW }]), { code: 'EIO' });
  assert.deepEqual(readdirSync(paths.dataDir), ['state.json']);
  assert.deepEqual(stateStore.load(), before);
  assert.deepEqual(logs, []);
});

test('a store Timer 0.1.0-beta.4 wrote with running timers opens with every timer as it was', async (t) => {
  // Written by that release's daemon (tag macos/timer/v0.1.0-beta.4) for made-up timers.
  const saved = new URL('./fixtures/beta4-store/', import.meta.url);
  const dataDir = tempDataDir(t);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  for (const name of ['state.json', 'scheduler.json', 'plays.json']) copyFileSync(new URL(name, saved), join(dataDir, name));
  const before = JSON.parse(readFileSync(new URL('state.json', saved), 'utf8'));
  const savedAt = before.timers.find((timer) => timer.runtime.status === 'paused').runtime.pausedAt;
  const { call, logs, sink } = await startTestDaemon(t, { dataDir, clock: createFakeClock(savedAt + 60_000) });

  const { timers } = (await call('GET', '/v1/timers')).body.structuredContent;
  assert.deepEqual(timers.map(({ definition, runtime }) => ({ definition, runtime })), before.timers);
  assert.deepEqual(timers.map(({ definition, projection }) => [definition.name, definition.kind, projection.status]), [
    ['Long run', 'countdown', 'running'], ['Desk time', 'stopwatch', 'running'], ['Rowing', 'interval', 'running'],
    ['Paused workout', 'interval', 'paused'], ['Tea', 'countdown', 'finished']
  ]);
  assert.deepEqual(sink.received, []);
  assert.deepEqual(readdirSync(dataDir).filter((name) => name.startsWith('state.corrupt-')), []);
  assert.ok(logs.every((line) => !/corrupt|could not/.test(line)), logs.join('\n'));
});
