// What the board's cards and its expanded view show for one timer, beyond the projection itself. All three
// timer styles render these models, so they agree on every number and label.
import type { TimerSnapshot } from '../agent.js';
import { intervalStep, intervalStepCount, type IntervalStep } from '../engine.js';
import type { Phase } from '../model.js';
import { formatElapsed, formatRemaining } from './format.js';

/** Up to this many steps, views draw one mark per step; longer workouts get a plain bar. */
export const STEP_STRIP_LIMIT = 60;

/** How many steps the expanded view's step list shows after the current one. */
export const STEP_LIST_AHEAD = 10;

/** The board's timer styles, from the owner-approved mockups. */
export const TIMER_STYLES = ['meter', 'display', 'ring'] as const;
export type TimerStyle = (typeof TIMER_STYLES)[number];
export const TIMER_STYLE_LABELS: Record<TimerStyle, string> = { meter: 'Meter', display: 'Display', ring: 'Ring' };
export const DEFAULT_TIMER_STYLE: TimerStyle = 'meter';

export function timerStyleOrDefault(value: unknown): TimerStyle {
  return TIMER_STYLES.includes(value as TimerStyle) ? (value as TimerStyle) : DEFAULT_TIMER_STYLE;
}

/** A step's name as the board shows it: its own label (`Squats`, `Focus`, `Rest`). */
export function stepLabel(step: Pick<IntervalStep, 'label'>): string {
  return step.label;
}

/**
 * Where the current step sits: `Round 3/8` across rounds, `Step 3/29` within a single round, or null for prep,
 * cooldown and a single-step round.
 */
export function stepPosition(definition: TimerSnapshot['definition'], step: Pick<IntervalStep, 'round' | 'segmentIndex'> | null): string | null {
  if (definition.kind !== 'interval' || !step || step.round === null) return null;
  if (definition.rounds > 1) return `Round ${step.round}/${definition.rounds}`;
  if (definition.segments.length > 1 && step.segmentIndex !== null) return `Step ${step.segmentIndex + 1}/${definition.segments.length}`;
  return null;
}

export type StripMark = 'done' | 'current' | 'upcoming';

export interface StepEntry {
  index: number;
  label: string;
  phase: Phase;
  durationMs: number;
  mark: StripMark;
}

export interface FocusView {
  /** The current step's 1-based position and the number of steps, prep and cooldown included; null when not an interval. */
  position: { index: number; count: number } | null;
  /** The next steps after the current one, at most two. */
  upcoming: IntervalStep[];
  /** One mark per step while there are at most `STEP_STRIP_LIMIT`; otherwise null (views draw a bar). */
  strip: StepEntry[] | null;
  /** The step list the expanded view shows: the previous step, the current one and up to `STEP_LIST_AHEAD` after it. */
  list: StepEntry[];
  /** Share of the whole timer done, 0 to 1; null for a stopwatch. */
  overall: number | null;
  /** Time left in the whole timer; null for a stopwatch. */
  totalRemainingMs: number | null;
}

function entry(definition: Extract<TimerSnapshot['definition'], { kind: 'interval' }>, index: number, current: number): StepEntry {
  const step = intervalStep(definition, index);
  const mark: StripMark = index < current ? 'done' : index === current ? 'current' : 'upcoming';
  return { index, label: step.label, phase: step.phase, durationMs: step.durationMs, mark };
}

/** The expanded view's data for `snapshot`, already projected at the time shown. */
export function focusView(snapshot: TimerSnapshot): FocusView {
  const { definition, projection } = snapshot;
  const overall = projection.totalMs ? Math.min(1, Math.max(0, projection.elapsedMs / projection.totalMs)) : projection.totalMs === 0 ? 1 : null;
  if (definition.kind !== 'interval') {
    return { position: null, upcoming: [], strip: null, list: [], overall, totalRemainingMs: projection.remainingMs };
  }
  const count = intervalStepCount(definition);
  // A finished interval has no current step: every step is done. An idle one starts before its first.
  const current = projection.step?.index ?? (projection.finished ? count : -1);
  const upcoming: IntervalStep[] = [];
  for (let index = current + 1; index < count && upcoming.length < 2; index++) upcoming.push(intervalStep(definition, index));
  const strip = count <= STEP_STRIP_LIMIT ? Array.from({ length: count }, (_, index) => entry(definition, index, current)) : null;
  const from = Math.max(0, Math.min(current - 1, count - 1));
  const to = Math.min(count, Math.max(current, 0) + STEP_LIST_AHEAD + 1);
  const list = Array.from({ length: Math.max(0, to - from) }, (_, offset) => entry(definition, from + offset, current));
  const position = projection.step ? { index: projection.step.index + 1, count } : null;
  return { position, upcoming, strip, list, overall, totalRemainingMs: projection.remainingMs };
}

export type CardPhase = Phase | 'done' | null;

/** Everything a card shows besides its controls, the same in every timer style. */
export interface CardModel {
  /** The large time: the step's time left, a countdown's time left, or a stopwatch's time elapsed. */
  time: string;
  /** The step label, or what the timer is (`Countdown`, `Stopwatch`, `Done`). */
  label: string;
  /** Whether `label` names a step (shown in the phase colour) rather than describing the timer. */
  isStep: boolean;
  phase: CardPhase;
  /** `Step 3/29`, `Round 3/8`, or null. */
  position: string | null;
  /** A short second line: `of 25:00` for a countdown, then the latest lap (`Lap 3 · 4:12`) when it has laps. */
  detail: string | null;
  /** The latest laps, newest first (at most five), for timers that record laps. */
  laps: { number: number; elapsed: string }[];
  /** The next step, or null when there is none (then `lastStep` says whether the current one is the last). */
  next: { label: string; phase: Phase; duration: string } | null;
  lastStep: boolean;
  /** Progress through the current step (or the whole countdown), 0 to 1; null for a stopwatch. */
  progress: number | null;
  /** Time left in the whole timer, for intervals; null otherwise. */
  totalRemaining: string | null;
}

export function cardModel(snapshot: TimerSnapshot): CardModel {
  const { definition, projection, runtime } = snapshot;
  const { step } = projection;
  const time = step ? formatRemaining(step.remainingMs) : projection.remainingMs !== null ? formatRemaining(projection.remainingMs) : formatElapsed(projection.elapsedMs);
  const finishedInterval = projection.finished && definition.kind === 'interval';
  const phase: CardPhase = step?.phase ?? (finishedInterval ? 'done' : null);
  const label = step ? stepLabel(step) : finishedInterval ? 'Done' : definition.kind === 'stopwatch' ? 'Stopwatch' : 'Countdown';
  const parts: string[] = [];
  if (definition.kind === 'countdown' && projection.totalMs !== null) parts.push(`of ${formatRemaining(projection.totalMs)}`);
  // Laps show on any timer that has them (stopwatches and lap-enabled countdowns), so a lap is visible at once.
  if (runtime.laps.length) parts.push(`Lap ${runtime.laps.length} · ${formatElapsed(runtime.laps[runtime.laps.length - 1].elapsedMs)}`);
  const detail = parts.length ? parts.join(' · ') : null;
  const laps = runtime.laps.slice(-5).map((lap, index, recent) => ({ number: runtime.laps.length - recent.length + index + 1, elapsed: formatElapsed(lap.elapsedMs) })).reverse();
  let progress: number | null = null;
  if (step) progress = step.durationMs > 0 ? step.elapsedMs / step.durationMs : 1;
  else if (projection.totalMs) progress = projection.elapsedMs / projection.totalMs;
  else if (projection.finished) progress = 1;
  return {
    time,
    label,
    isStep: step !== null,
    phase,
    position: stepPosition(definition, step),
    detail,
    laps,
    next: projection.next ? { label: stepLabel(projection.next), phase: projection.next.phase, duration: formatRemaining(projection.next.durationMs) } : null,
    lastStep: step !== null && projection.next === null,
    progress: progress === null ? null : Math.min(1, Math.max(0, progress)),
    totalRemaining: definition.kind === 'interval' && projection.remainingMs !== null && !projection.finished ? formatRemaining(projection.remainingMs) : null
  };
}
