import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyStore, operations, timerSnapshot } from '../dist/index.js';
import { STEP_STRIP_LIMIT, focusView, stepLabel, stepPosition } from '../dist/view/view-model.js';

const T0 = Date.UTC(2026, 9, 19, 8, 0, 0);
const s = (seconds) => seconds * 1_000;

/** The started timer for `input`, as the board sees it `at` ms later. */
function snapshotAt(input, at, steps = []) {
  let outcome = operations.start(emptyStore(), input, T0);
  assert.ok(outcome.ok, JSON.stringify(outcome));
  const id = outcome.result.timer.definition.id;
  for (const [operation, offset] of steps) {
    outcome = operations[operation](outcome.store, { id }, T0 + offset);
    assert.ok(outcome.ok);
  }
  return timerSnapshot(outcome.store.timers[0], T0 + at);
}

const workout = (count, extra = {}) => ({
  timer: {
    kind: 'interval',
    rounds: 1,
    prepMs: s(10),
    segments: Array.from({ length: count }, (_, index) => ({ label: index % 2 ? 'Rest' : `Move ${index / 2 + 1}`, phase: index % 2 ? 'rest' : 'work', durationMs: s(index % 2 ? 20 : 40) })),
    ...extra
  }
});

test('focusView of a running workout: position, the next two steps, the strip and time left', () => {
  // 10 s prep, then Move 1 (40 s), Rest, Move 2 ...; 55 s in is 5 s into Move 1's rest... 10 + 40 = 50, so Rest has 15 s left.
  const snapshot = snapshotAt(workout(5), s(55));
  const view = focusView(snapshot);
  assert.deepEqual(view.position, { index: 3, count: 6 });
  assert.deepEqual(view.upcoming.map((step) => [step.label, step.durationMs]), [['Move 2', s(40)], ['Rest', s(20)]]);
  assert.deepEqual(view.strip.map((mark) => mark.mark), ['done', 'done', 'current', 'upcoming', 'upcoming', 'upcoming']);
  assert.deepEqual(view.strip.map((mark) => mark.label), ['Prep', 'Move 1', 'Rest', 'Move 2', 'Rest', 'Move 3']);
  assert.equal(view.totalRemainingMs, s(10 + 40 * 3 + 20 * 2) - s(55));
  assert.ok(Math.abs(view.overall - 55 / 170) < 1e-9);
  assert.equal(stepPosition(snapshot.definition, snapshot.projection.step), 'Step 2/5');
  assert.equal(stepLabel(snapshot.projection.step), 'Rest');
});

test('focusView at the edges: idle, the last step, finished, prep and rounds', () => {
  const idle = operations.create(emptyStore(), workout(3), T0);
  const idleView = focusView(timerSnapshot(idle.store.timers[0], T0));
  // An idle interval shows its first step as the current one.
  assert.deepEqual(idleView.position, { index: 1, count: 4 });
  assert.deepEqual(idleView.upcoming.map((step) => step.label), ['Move 1', 'Rest']);
  assert.deepEqual(idleView.strip.map((mark) => mark.mark), ['current', 'upcoming', 'upcoming', 'upcoming']);

  const last = focusView(snapshotAt(workout(3), s(10 + 40 + 20 + 5)));
  assert.deepEqual([last.position, last.upcoming], [{ index: 4, count: 4 }, []]);

  const finished = snapshotAt(workout(3), s(1_000));
  const done = focusView(finished);
  assert.deepEqual([done.position, done.upcoming, done.overall, done.totalRemainingMs], [null, [], 1, 0]);
  assert.ok(done.strip.every((mark) => mark.mark === 'done'));

  const prep = snapshotAt(workout(3), s(2));
  assert.equal(stepPosition(prep.definition, prep.projection.step), null);

  const tabata = snapshotAt({ preset: 'tabata' }, s(10 + 30 * 2 + 5));
  assert.equal(stepPosition(tabata.definition, tabata.projection.step), 'Round 3/8');
});

test('long workouts get no strip, and countdowns and stopwatches no steps', () => {
  const long = focusView(snapshotAt({ timer: { kind: 'interval', rounds: 31, segments: [{ label: 'Work', phase: 'work', durationMs: s(20) }, { label: 'Rest', phase: 'rest', durationMs: s(10) }] } }, s(5)));
  assert.ok(62 > STEP_STRIP_LIMIT);
  assert.equal(long.strip, null);
  assert.deepEqual(long.position, { index: 1, count: 62 });

  const countdown = focusView(snapshotAt({ timer: { kind: 'countdown', durationMs: s(100) } }, s(25)));
  assert.deepEqual([countdown.position, countdown.upcoming, countdown.strip, countdown.overall, countdown.totalRemainingMs], [null, [], null, 0.25, s(75)]);

  const stopwatch = focusView(snapshotAt({ timer: { kind: 'stopwatch' } }, s(25)));
  assert.deepEqual([stopwatch.overall, stopwatch.totalRemainingMs], [null, null]);
  assert.equal(stepPosition(snapshotAt({ timer: { kind: 'stopwatch' } }, 0).definition, null), null);
});

import { DEFAULT_TIMER_STYLE, TIMER_STYLES, boardAppearance, cardModel, parseBoardAppearance } from '../dist/view/view-model.js';

test('cardModel gives every style the same time, label, position, next step and progress', () => {
  const hiit = cardModel(snapshotAt(workout(5), s(55)));
  assert.deepEqual(
    { time: hiit.time, label: hiit.label, isStep: hiit.isStep, phase: hiit.phase, position: hiit.position, next: hiit.next, lastStep: hiit.lastStep, totalRemaining: hiit.totalRemaining },
    { time: '0:15', label: 'Rest', isStep: true, phase: 'rest', position: 'Step 2/5', next: { label: 'Move 2', phase: 'work', duration: '0:40' }, lastStep: false, totalRemaining: '1:55' }
  );
  assert.ok(Math.abs(hiit.progress - 0.25) < 1e-9);
  assert.equal(cardModel(snapshotAt(workout(3), s(10 + 40 + 20 + 5))).lastStep, true);
  const done = cardModel(snapshotAt(workout(3), s(1_000)));
  assert.deepEqual([done.label, done.phase, done.isStep, done.progress, done.totalRemaining], ['Done', 'done', false, 1, null]);
  const tea = cardModel(snapshotAt({ timer: { kind: 'countdown', durationMs: s(100) } }, s(25)));
  assert.deepEqual([tea.time, tea.label, tea.detail, tea.phase, tea.progress], ['1:15', 'Countdown', 'of 1:40', null, 0.25]);
  const run = cardModel(snapshotAt({ timer: { kind: 'stopwatch' } }, s(70), [['lap', s(30)]]));
  assert.deepEqual([run.time, run.label, run.detail, run.progress], ['1:10', 'Stopwatch', 'Lap 1 · 0:30', null]);
  assert.deepEqual(run.laps, [{ number: 1, elapsed: '0:30' }]);
  const recorded = Array.from({ length: 999 }, (_, index) => ['lap', s(index + 1)]);
  const longRun = cardModel(snapshotAt({ timer: { kind: 'stopwatch' } }, s(1_000), recorded));
  assert.equal(longRun.laps.length, 999);
  assert.deepEqual(longRun.laps.at(-1), { number: 1, elapsed: '0:01' });
  // A lap on a lap-enabled countdown shows next to its total, so pressing L always shows a change. A lap records
  // the time elapsed when it was taken.
  const amrap = cardModel(snapshotAt({ timer: { kind: 'countdown', durationMs: s(600), lapsEnabled: true } }, s(200), [['lap', s(90)], ['lap', s(150)]]));
  assert.deepEqual([amrap.detail, amrap.laps], ['of 10:00 · Lap 2 · 2:30', [{ number: 2, elapsed: '2:30' }, { number: 1, elapsed: '1:30' }]]);
  assert.deepEqual(cardModel(snapshotAt({ timer: { kind: 'countdown', durationMs: s(600) } }, s(5))).laps, []);
});

test('board appearance keeps known values and defaults the rest', () => {
  assert.deepEqual(TIMER_STYLES, ['meter', 'display', 'ring']);
  assert.deepEqual(boardAppearance({ family: 'graphite', mode: 'dark', timerStyle: 'ring' }), { family: 'graphite', mode: 'dark', timerStyle: 'ring' });
  assert.deepEqual(boardAppearance({ mode: 'light' }), { family: 'default', mode: 'light', timerStyle: DEFAULT_TIMER_STYLE });
  assert.deepEqual(boardAppearance({ family: 'neon', mode: 'sepia', timerStyle: 'flip' }), { family: 'default', mode: 'system', timerStyle: 'meter' });
  for (const text of [null, '', 'nope', '[]', '42']) assert.deepEqual(parseBoardAppearance(text), { family: 'default', mode: 'system', timerStyle: 'meter' }, String(text));
  assert.deepEqual(parseBoardAppearance('{"timerStyle":"display","family":"mono"}'), { family: 'mono', mode: 'system', timerStyle: 'display' });
});

test('focusView lists the previous step, the current one and up to ten after it', () => {
  const view = focusView(snapshotAt(workout(29), s(10 + 40 + 20 + 40 + 5)));
  assert.equal(view.list[0].mark, 'done');
  assert.equal(view.list[1].mark, 'current');
  assert.equal(view.list.length, 12);
  assert.ok(view.list.slice(2).every((entry) => entry.mark === 'upcoming'));
});
