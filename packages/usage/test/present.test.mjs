import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountBadge, compactDuration, needsAttention, paceText, resetText, spanLabel, summarize, usedTone, windowPace, windowTitle } from '../dist/present.js';
import { createUsageStatus } from '../dist/index.js';

const now = Date.parse('2026-10-08T12:00:00Z');
const window = (overrides = {}) => ({ limitId: 'codex', label: 'codex · primary', kind: 'provider-reported-quota', usedPercent: 50, usedKind: 'provider-reported-quota', remainingPercent: 50, remainingKind: 'calculated-estimate', durationMinutes: 300, resetsAt: new Date(now + 150 * 60_000).toISOString(), ...overrides });
const account = (overrides = {}) => ({ id: 'a', label: 'Personal', provider: 'codex-chatgpt', source: 'Codex app-server', plan: 'pro', observedAt: new Date(now).toISOString(), state: 'ok', windows: [window()], resetCredits: null, errors: [], ...overrides });

test('names windows by span and only prefixes non-default Codex buckets', () => {
  assert.equal(spanLabel(300), '5-hour');
  assert.equal(spanLabel(10080), 'Weekly');
  assert.equal(spanLabel(43200), 'Monthly');
  assert.equal(spanLabel(2880), '2-day');
  assert.equal(spanLabel(45), '45-minute');
  assert.equal(windowTitle(account(), window()), '5-hour usage');
  const multi = account({ windows: [window(), window({ limitId: 'gpt_pro', label: 'GPT Pro · secondary', durationMinutes: 10080 })], limitAccess: [{ limitId: 'gpt_pro', label: 'GPT Pro', rateLimitReachedType: null, spendControlReached: null }] });
  assert.equal(windowTitle(multi, multi.windows[1]), 'GPT Pro · Weekly usage');
  assert.equal(windowTitle(account(), window({ durationMinutes: null })), 'Primary usage');
  assert.equal(windowTitle(account({ provider: 'antigravity' }), window({ label: 'gemini', durationMinutes: null })), 'gemini');
});

test('formats compact countdowns', () => {
  assert.equal(compactDuration(5 * 86_400_000 + 18 * 3_600_000 + 5 * 60_000), '5d 18h');
  assert.equal(compactDuration(2 * 3_600_000 + 14 * 60_000), '2h 14m');
  assert.equal(compactDuration(42 * 60_000), '42m');
  assert.equal(compactDuration(10_000), 'under 1m');
  assert.equal(resetText(new Date(now - 1).toISOString(), now), 'Reset due');
  assert.equal(resetText(null, now), 'Reset time unavailable');
});

test('estimates pace from the average rate and stays quiet early in a window', () => {
  // Half the window elapsed with 50% used: on pace for 100% exactly at reset.
  const even = windowPace(window(), now);
  assert.equal(even.projectedPercent, 100);
  assert.equal(even.beforeReset, false);
  const fast = windowPace(window({ usedPercent: 80 }), now);
  assert.equal(fast.beforeReset, true);
  assert.equal(Math.round(fast.exhaustsInMs / 60_000), 38);
  assert.equal(windowPace(window({ resetsAt: new Date(now + 299 * 60_000).toISOString() }), now), null);
  assert.equal(windowPace(window({ durationMinutes: null }), now), null);
  assert.equal(windowPace(window({ usedPercent: 100 }), now).exhaustsInMs, 0);
});

test('words the pace projection in the chosen used or remaining mode', () => {
  // 30% used halfway through the window: on pace for 60% used, so 40% left, at the reset.
  const onPace = windowPace(window({ usedPercent: 30, remainingPercent: 70 }), now);
  assert.equal(onPace.beforeReset, false);
  assert.deepEqual(paceText(onPace, 'used'), { line: 'On pace · 60% by reset', sentence: '60% used by the reset.' });
  assert.deepEqual(paceText(onPace, 'remaining'), { line: 'On pace · 40% left by reset', sentence: '40% left at the reset.' });
  // A projection above 100% caps at 100% used and floors at 0% left.
  const over = { projectedPercent: 140, exhaustsInMs: 60_000, beforeReset: false };
  assert.deepEqual(paceText(over, 'used'), { line: 'On pace · 100% by reset', sentence: '100% used by the reset.' });
  assert.deepEqual(paceText(over, 'remaining'), { line: 'On pace · 0% left by reset', sentence: '0% left at the reset.' });
  const idle = windowPace(window({ usedPercent: 0, remainingPercent: 100 }), now);
  assert.equal(idle.projectedPercent, 0);
  assert.deepEqual(paceText(idle, 'used'), { line: 'On pace · 0% by reset', sentence: '0% used by the reset.' });
  assert.deepEqual(paceText(idle, 'remaining'), { line: 'On pace · 100% left by reset', sentence: '100% left at the reset.' });
});

test('maps states to badges and summarizes attention, next reset, and highest usage', () => {
  assert.deepEqual(accountBadge(account(), now), { label: 'Up to date', tone: 'good' });
  assert.equal(accountBadge(account({ observedAt: new Date(now - 10 * 60_000).toISOString() }), now).label, 'Stale');
  assert.equal(accountBadge(account({ provider: 'claude-code', state: 'unavailable', observedAt: null, windows: [], errors: [{ code: 'claude_awaiting_snapshot', message: '' }] }), now).label, 'Waiting for data');
  assert.equal(accountBadge(account({ provider: 'claude-code', source: 'Claude Code status-line snapshot', observedAt: new Date(now - 3_600_000).toISOString() }), now).label, 'Seen 1h ago');
  // A live Claude read is not a snapshot: when old, it is stale and needs attention.
  const staleLive = account({ provider: 'claude-code', source: 'Claude usage (local sign-in)', observedAt: new Date(now - 3_600_000).toISOString() });
  assert.equal(accountBadge(staleLive, now).label, 'Stale');
  assert.equal(needsAttention(staleLive, now), true);
  assert.equal(accountBadge(account({ state: 'blocked' }), now).tone, 'bad');
  assert.equal(usedTone(59), 'good');
  assert.equal(usedTone(85), 'bad');
  const status = createUsageStatus([
    account(),
    account({ id: 'b', label: 'Work', windows: [window({ usedPercent: 91, resetsAt: new Date(now + 30 * 60_000).toISOString() })] }),
    account({ id: 'c', label: 'Claude', provider: 'claude-code', state: 'unavailable', observedAt: null, windows: [] }),
  ]);
  const summary = summarize(status, now);
  assert.equal(summary.total, 3);
  assert.equal(summary.attention, 2);
  assert.equal(summary.nextReset.account, 'Work');
  assert.deepEqual([summary.highest.account, summary.highest.used], ['Work', 91]);
});

test('labels model-scoped Claude weekly windows and switches between used and remaining', async () => {
  const { displayPercent, resetDetails } = await import('../dist/present.js');
  const claude = account({ provider: 'claude-code' });
  assert.equal(windowTitle(claude, window({ limitId: 'seven_day_fable', label: 'Seven-day Fable quota', durationMinutes: 10080 })), 'Weekly Fable usage');
  assert.equal(windowTitle(claude, window({ limitId: 'seven_day', label: 'Seven-day quota', durationMinutes: 10080 })), 'Weekly usage');
  assert.deepEqual(displayPercent(window({ usedPercent: 30, remainingPercent: 70 }), 'used'), { value: 30, calculated: false, tone: 'good' });
  assert.deepEqual(displayPercent(window({ usedPercent: 30, remainingPercent: 70 }), 'remaining'), { value: 70, calculated: true, tone: 'good' });
  const details = resetDetails(window(), now);
  assert.equal(details.elapsedPercent, 50);
  assert.equal(details.windowStart, new Date(now - 150 * 60_000).toISOString());
  assert.equal(resetDetails(window({ resetsAt: null }), now).remainingMs, null);
});

test('sorts by recent use from history and by soonest reset, and finds resets in history', async () => {
  const { sortAccounts, lastUsedAt, historyResets } = await import('../dist/present.js');
  const { historyWindowKey } = await import('../dist/history.js');
  const key = historyWindowKey(window());
  const a = account({ id: 'a', windows: [window({ resetsAt: new Date(now + 5 * 3_600_000).toISOString() })] });
  const b = account({ id: 'b', windows: [window({ resetsAt: new Date(now + 3_600_000).toISOString() })] });
  const c = account({ id: 'c', windows: [] });
  const history = { schemaVersion: 1, series: { a: { [key]: [[now - 600_000, 10], [now - 300_000, 20]] }, b: { [key]: [[now - 900_000, 10], [now - 800_000, 30], [now - 100_000, 30]] } } };
  assert.equal(lastUsedAt(a, history), now - 300_000);
  assert.deepEqual(sortAccounts([c, b, a], 'recent', history, now).map((item) => item.id), ['a', 'b', 'c']);
  assert.deepEqual(sortAccounts([c, a, b], 'expiring', history, now).map((item) => item.id), ['b', 'a', 'c']);
  assert.deepEqual(sortAccounts([c, a, b], 'default', history, now).map((item) => item.id), ['c', 'a', 'b']);
  assert.deepEqual(historyResets([[1, 50], [2, 60], [3, 2], [4, 3], [5, 1]]), [3]);
});

test('builds a day-part activity grid with top accounts from usage increases', async () => {
  const { activityGrid } = await import('../dist/present.js');
  const { historyWindowKey } = await import('../dist/history.js');
  const key = historyWindowKey(window());
  const base = new Date(now); base.setHours(13, 5, 0, 0);
  const t = base.getTime();
  const history = { schemaVersion: 1, series: { a: { [key]: [[t, 10], [t + 600_000, 15], [t + 1_200_000, 12], [t + 3_600_000, 20]] } } };
  const { cells, max, dayStarts } = activityGrid(history, [account({ id: 'a', label: 'Work' })], t + 3_700_000, 7);
  assert.equal(dayStarts.length, 7);
  assert.equal(cells.length, 4);
  assert.deepEqual(cells[2][6], { value: 13, top: [{ account: 'Work', points: 13 }] });
  assert.equal(cells[1][6].value, 0);
  assert.equal(max, 13);
  assert.equal(activityGrid(history, [], t, 7).max, 0);
});

test('keeps activity contributors with the same display name separate by account id', async () => {
  const { activityGrid } = await import('../dist/present.js');
  const base = new Date(now); base.setHours(13, 5, 0, 0);
  const t = base.getTime();
  const accounts = [account({ id: 'a', label: 'Work' }), account({ id: 'b', label: 'Work' })];
  const history = { schemaVersion: 1, series: {
    a: { primary: [[t, 10], [t + 600_000, 15]], weekly: [[t, 20], [t + 600_000, 23]] },
    b: { primary: [[t, 30], [t + 600_000, 40]] },
  } };
  const { cells, max } = activityGrid(history, accounts, t + 1_200_000, 1);
  assert.deepEqual(cells[2][0], { value: 18, top: [{ account: 'Work', points: 10 }, { account: 'Work', points: 8 }] });
  assert.equal(max, 18);
  assert.deepEqual(activityGrid(undefined, accounts, t, 1).cells[2][0], { value: 0, top: [] });
});

test('rounds activity totals without float noise or dropping fine-grained history', async () => {
  const { activityGrid } = await import('../dist/present.js');
  const base = new Date(now); base.setHours(13, 5, 0, 0);
  const t = base.getTime();
  const accounts = [account({ id: 'a', label: 'Work' }), account({ id: 'b', label: 'Work' })];
  const history = { schemaVersion: 1, series: {
    a: { primary: [[t, 0], [t + 600_000, 0.01]] },
    b: { primary: [[t, 0.05], [t + 600_000, 0.06]], weekly: [[t, 0.02], [t + 600_000, 0.05]] },
  } };
  assert.deepEqual(activityGrid(history, accounts, t + 1_200_000, 1).cells[2][0], { value: 0.1, top: [{ account: 'Work', points: 0 }, { account: 'Work', points: 0 }] });
  const fine = { schemaVersion: 1, series: { a: { primary: Array.from({ length: 21 }, (_, index) => [t + index * 1_000, index * 0.004]) } } };
  assert.equal(activityGrid(fine, accounts, t + 1_200_000, 1).cells[2][0].value, 0.1);
  const step = (count) => Array.from({ length: count + 1 }, (_, index) => [t + index * 1_000, index % 2 ? 99.99 : 0]);
  const large = { schemaVersion: 1, series: { a: { primary: step(954) }, b: { primary: step(1316) } } };
  assert.equal(activityGrid(large, accounts, t + 1_200_000, 1).cells[2][0].value, 113488.7);
});

test('groups Antigravity buckets and Factory limits into tabs and lists exhausted and low windows', async () => {
  const { windowGroups, limitAlerts, windowTitle } = await import('../dist/present.js');
  const { antigravitySpan } = await import('../dist/snapshots.js');
  assert.equal(antigravitySpan('gemini-5h'), 300);
  assert.equal(antigravitySpan('3p-weekly'), 10080);
  assert.equal(antigravitySpan('gemini'), null);
  const w = (limitId, used, durationMinutes) => window({ limitId, label: limitId, usedPercent: used, remainingPercent: 100 - used, durationMinutes });
  const google = account({ id: 'g', label: 'Google', provider: 'antigravity', windows: [w('3p-5h', 0, 300), w('3p-weekly', 100, 10080), w('gemini-5h', 0, 300), w('gemini-weekly', 90, 10080)] });
  assert.deepEqual(windowGroups(google).map((group) => [group.id, group.label, group.windows.length]), [['gemini', 'Gemini', 2], ['3p', 'Third-party', 2]]);
  assert.equal(windowTitle(google, google.windows[1]), 'Weekly usage');
  const factory = account({ id: 'f', provider: 'factory-droid', windows: [w('standard_weekly', 10, 10080), w('core_weekly', 0, 10080)] });
  assert.deepEqual(windowGroups(factory).map((group) => group.label), ['Standard', 'Core']);
  assert.equal(windowGroups(account()), null);
  const { exhausted, low } = limitAlerts([google, factory]);
  assert.deepEqual(exhausted.map((item) => item.window), ['Third-party · Weekly usage']);
  assert.deepEqual(low.map((item) => [item.account, item.window, item.used]), [['Google', 'Gemini · Weekly usage', 90]]);
});

test('distinguishes equal-length Antigravity quota windows when both groups are shown', async () => {
  const { groupedWindowTitle, windowGroups } = await import('../dist/present.js');
  const windows = ['gemini-5h', 'gemini-weekly', '3p-5h', '3p-weekly'].map((limitId) =>
    window({ limitId, label: limitId, durationMinutes: limitId.endsWith('5h') ? 300 : 10080 }));
  const google = account({ provider: 'antigravity', windows });
  const groups = windowGroups(google);
  assert.deepEqual(windows.map((entry) => groupedWindowTitle(google, entry, groups)), [
    'Gemini · 5-hour usage', 'Gemini · Weekly usage',
    'Third-party · 5-hour usage', 'Third-party · Weekly usage',
  ]);
  const geminiOnly = { ...google, windows: windows.slice(0, 2) };
  assert.deepEqual(geminiOnly.windows.map((entry) => groupedWindowTitle(geminiOnly, entry, windowGroups(geminiOnly))), [
    '5-hour usage', 'Weekly usage',
  ]);
});

test('orders Gemini before third-party groups and lists the next three resets', async () => {
  const { windowGroups, summarize } = await import('../dist/present.js');
  const { createUsageStatus } = await import('../dist/index.js');
  const w = (limitId, minutes) => window({ limitId, label: limitId, durationMinutes: 300, resetsAt: new Date(now + minutes * 60_000).toISOString() });
  const google = account({ id: 'g', provider: 'antigravity', windows: [w('3p-5h', 10), w('gemini-5h', 20)] });
  assert.deepEqual(windowGroups(google).map((group) => group.id), ['gemini', '3p']);
  const status = createUsageStatus([google, account({ id: 'c', windows: [w('codex', 5), w('other', 600)] })]);
  assert.deepEqual(summarize(status, now).nextResets.map((reset) => [reset.accountId, reset.window]), [['c', '5-hour usage'], ['g', 'Third-party · 5-hour usage'], ['g', 'Gemini · 5-hour usage']]);
});

test('clips trend series to a range, anchoring the last earlier point at the cutoff', async () => {
  const { clipSeries, trendRange, trendSpanText } = await import('../dist/present.js');
  const hour = 3_600_000;
  const day = trendRange('48h').ms;
  const cutoff = now - day;
  // Entirely inside the range: unchanged.
  const inside = [[now - 10 * hour, 20], [now - 5 * hour, 30], [now - hour, 35]];
  assert.deepEqual(clipSeries(inside, now, day), { points: inside, observed: inside });
  // Straddling the cutoff: older points drop and the last of them is drawn at the cutoff, but is not an observation.
  const straddle = [[now - 72 * hour, 5], [now - 60 * hour, 80], [now - 40 * hour, 2], [now - hour, 10]];
  assert.deepEqual(clipSeries(straddle, now, day), { points: [[cutoff, 80], [now - 40 * hour, 2], [now - hour, 10]], observed: [[now - 40 * hour, 2], [now - hour, 10]] });
  // Everything older than the range: nothing to show.
  assert.deepEqual(clipSeries([[now - 80 * hour, 10], [now - 49 * hour, 12]], now, day), { points: [], observed: [] });
  assert.deepEqual(clipSeries([], now, day), { points: [], observed: [] });
  // All history keeps every point.
  assert.deepEqual(clipSeries(straddle, now, trendRange('all').ms), { points: straddle, observed: straddle });
  // Remaining-mode values (and fractions) pass through as given, including the moved anchor.
  const remaining = [[now - 30 * hour, 62.5], [now - 26 * hour, 37.25], [now - 2 * hour, 99.99]];
  assert.deepEqual(clipSeries(remaining, now, trendRange('24h').ms).points, [[now - 24 * hour, 37.25], [now - 2 * hour, 99.99]]);
  // The label names the full range once covered, otherwise the shorter span shown.
  assert.equal(trendSpanText(now - 48 * hour, now, trendRange('48h')), '48h');
  assert.equal(trendSpanText(now - 29 * hour, now, trendRange('48h')), '1d 5h');
  assert.equal(trendSpanText(now - (5 * 24 + 3) * hour, now, trendRange('all')), '5d 3h');
});

test('a trend needs three recorded observations across 30 minutes of its range, not counting the anchor', async () => {
  const { clipSeries, trendRange, trendReady } = await import('../dist/present.js');
  const hour = 3_600_000;
  const day = trendRange('48h').ms;
  const ready = (points, range = day) => trendReady(clipSeries(points, now, range).observed);
  // Two recent observations plus an older one drawn at the cutoff: three points spanning 48h, but only two observations.
  assert.equal(clipSeries([[now - 60 * hour, 40], [now - 5 * 60_000, 41], [now, 42]], now, day).points.length, 3);
  assert.equal(ready([[now - 60 * hour, 40], [now - 5 * 60_000, 41], [now, 42]]), false);
  // Three recent observations spanning less than 30 minutes.
  assert.equal(ready([[now - 60 * hour, 40], [now - 29 * 60_000, 41], [now - 10 * 60_000, 42], [now, 43]]), false);
  // A qualifying series keeps its anchor for drawing.
  const qualifying = [[now - 60 * hour, 40], [now - 40 * 60_000, 41], [now - 10 * 60_000, 42], [now, 43]];
  assert.equal(ready(qualifying), true);
  assert.deepEqual(clipSeries(qualifying, now, day).points[0], [now - day, 40]);
  // All history counts every recorded point.
  assert.equal(ready([[now - 60 * hour, 40], [now - 5 * 60_000, 41], [now, 42]], trendRange('all').ms), true);
});

test('a finite trend range ends at its end time', async () => {
  const { clipSeries, trendRange, trendReady } = await import('../dist/present.js');
  const hour = 3_600_000;
  const day = trendRange('48h').ms;
  // A point at exactly the end is kept; later (clock-rollback) points are not.
  assert.deepEqual(clipSeries([[now - 2 * hour, 10], [now - hour, 11], [now, 12], [now + 1, 13]], now, day).observed, [[now - 2 * hour, 10], [now - hour, 11], [now, 12]]);
  // Entirely future-dated: nothing to show.
  assert.deepEqual(clipSeries([[now + hour, 10], [now + 2 * hour, 11], [now + 3 * hour, 12]], now, day), { points: [], observed: [] });
  // Old plus future-dated: no observation in the range, so no anchor and no trend.
  const oldAndFuture = [[now - 72 * hour, 5], [now + hour, 10], [now + 2 * hour, 11]];
  assert.deepEqual(clipSeries(oldAndFuture, now, day), { points: [], observed: [] });
  assert.equal(trendReady(clipSeries(oldAndFuture, now, day).observed), false);
});

test('a reset exactly at the trend cutoff keeps its marker in used and remaining modes', async () => {
  const { clipSeries, historyResets, trendRange } = await import('../dist/present.js');
  const hour = 3_600_000;
  const day = trendRange('48h').ms;
  const cutoff = now - day;
  const series = [[cutoff - hour, 80], [cutoff, 2], [now - hour, 10], [now, 11]];
  const { points } = clipSeries(series, now, day);
  assert.deepEqual(historyResets(series), [cutoff]);
  assert.deepEqual(historyResets(points), [cutoff]);
  // Remaining mode draws 100 - used; the chart detects resets as rises, as UsageTrend does.
  const remaining = points.map(([time, used]) => [time, 100 - used]);
  assert.deepEqual(historyResets(remaining.map(([time, value]) => [time, 100 - value])), [cutoff]);
  // The anchor is drawn but not counted, and an unchanged value at the cutoff needs no anchor.
  assert.equal(clipSeries(series, now, day).observed.length, 3);
  assert.deepEqual(clipSeries([[cutoff - hour, 3], [cutoff, 3], [now, 4]], now, day).points, [[cutoff, 3], [now, 4]]);
});
