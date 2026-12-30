import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runnerImport } from 'vite';
import { isUsageStatus, usageText } from '../dist/index.js';
import { isUsageHistory } from '../dist/history.js';
import { isMeasureHistory } from '../dist/measure-history.js';
import { catalog } from '../dist/providers/catalog.js';
import { dashboardAccounts, previewTime as now } from './fixtures/dashboard-accounts.mjs';
import { signedOffAccounts, signedOffTime } from './fixtures/signed-off-accounts.mjs';

const load = async (file) => (await runnerImport(fileURLToPath(new URL('../src/dashboard/' + file + '.ts', import.meta.url)), { configFile: false })).module;
const { liveAccount, readDashboard } = await load('live');
const m = await load('model');
const graphs = await load('graphs');
const trends = await load('trend');
const data = dashboardAccounts(now, { omitted: 2 });
const read = (status) => readDashboard(status, data.history, now, data.measures, data.profiles.profiles);
const result = read(data.status);
const find = (id) => result.accounts.find((a) => a.id === id);
const raw = (id) => data.status.accounts.find((a) => a.id === id);
const change = (id, patch) => liveAccount({ ...raw(id), ...patch }, data.history, now, data.measures);

test('fixture uses both wire histories, catalog fields, and a tolerant frame for future and duplicate accounts', () => {
  assert.ok(isUsageStatus(dashboardAccounts(now, { future: false }).status));
  assert.ok(isUsageHistory(data.history));
  assert.ok(isMeasureHistory(data.measures));
  assert.equal(read({}), null);
  assert.equal(m.omittedText(result.newer), '2 accounts are not shown');
  assert.equal(m.omittedText(read(dashboardAccounts().status).newer), '');
  assert.equal(m.hiddenText(result.hiddenOnes), '1 hidden account not counted');
  assert.equal(find('hidden').pinned, true);
  assert.ok(!m.groupByProvider(result.accounts).flatMap((g) => g.accounts).includes(find('hidden')));
  assert.deepEqual(m.PROVIDERS.map((p) => p.id).sort(), Object.keys(catalog).sort());
  for (const p of m.PROVIDERS) {
    const original = catalog[p.id];
    assert.equal(p.name, p.id === 'opencode' ? 'OpenCode Go' : original.name);
    for (const key of ['category', 'credentials', 'scopeField']) assert.deepEqual(p[key], original[key]);
    if (p.credentials.some((field) => field.alsoAllows)) assert.match(p.docs, /^https:/);
  }
  assert.equal(m.provider('future-provider').id, 'unknown');
  assert.equal(find('future').name, 'New service');
  assert.ok(m.unread(find('future')));
  assert.equal(m.unavailableText('unknown'), '');
  assert.equal(find('current').quota[0].past.length, 384);
});

test('account words include a distinct ID failure, all three down reasons and retained blocked values', () => {
  const labels = { current: 'Up to date', older: 'Older values', rail: 'Partly read', waiting: 'Waiting',
    boat: 'Blocked', missing: 'Key missing', refused: 'Key refused', no_permission: 'Key not allowed',
    wrong_scope: 'ID not found', plan_required: 'Needs another plan', provider_down: 'No answer',
    timeout: 'No answer', bad_answer: 'No answer', future: 'Needs a newer Subset', research: 'Signed out' };
  for (const [id, label] of Object.entries(labels)) assert.equal(m.STATE[find(id).state].label, label);
  assert.equal(m.STATE.loading.label, 'Reading');
  assert.equal(new Set(['provider_down', 'timeout', 'bad_answer'].map((id) => find(id).problem)).size, 3);
  assert.equal(find('boat').credits[0].amount, -3.1);
  assert.equal(find('boat').spend.amount, 79.2);
  assert.equal(find('boat').includes[0].unit, 'hours');
  assert.match(find('boat').problem, /sandboxes/);
  assert.equal(find('side').quota.length, 2);
  assert.equal(find('refused').spend.asOf, raw('refused').observedAt);
  assert.match(m.problemText(find('refused')), /Key refused.*restart Subset.*2d ago/);
  assert.equal(change('gateway', { state: 'partial', errors: raw('refused').errors }).state, 'partly');
});

test('the ten missing reasons have words and each empty figure stays a sentence on a current account', () => {
  const words = { not_offered: 'Not offered by this provider', none_set: 'None set', plan_required: 'Needs another plan',
    needs_second_key: 'Needs a second key', needs_scope: 'Needs an ID', no_figure: 'No figure here',
    no_permission: 'Not allowed for this key', failed: 'Could not be read', other_currency: 'In another currency', unknown: 'Unknown' };
  const seen = new Set(result.accounts.flatMap((a) => a.missing.map((item) => item.reason)));
  assert.deepEqual(seen, new Set(Object.keys(words)));
  for (const reason of seen) assert.equal(m.missingText({ measure: 'spend', reason }), words[reason]);
  for (const [id, kind, text] of [['no-days', 'spend', 'No completed day yet'], ['no-charges', 'spend', 'No charges yet'],
    ['no-bill', 'spend', 'No open bill yet'], ['lab', 'cap', 'No limit set'], ['unlimited', 'credit', 'Unlimited account, no wallet']]) {
    const account = find(id);
    assert.equal(account.state, 'ok');
    assert.equal(m.gap(account, kind).short, text);
    assert.equal(account[{ spend: 'spend', cap: 'caps', credit: 'credits' }[kind]], undefined);
  }
  assert.equal(m.uncounted(find('currency')), 'In another currency');
  assert.equal(find('currency').spend, undefined);
});

test('the refresh threshold and the older state differ, and next try uses the local calendar', () => {
  const at = (ms) => new Date(now - ms).toISOString();
  const age = (ms, staleAfterMs) => change('hosting', { observedAt: at(ms), staleAfterMs });
  const hour = 3600000;
  assert.equal(age(600000, 6 * hour).stale, false);
  assert.equal(age(6 * hour - 1, 6 * hour).state, 'ok');
  assert.equal(age(6 * hour, 6 * hour).state, 'older');
  assert.equal(age(299999).stale, false);
  assert.equal(age(300000).stale, true);
  assert.equal(age(hour - 1).state, 'ok');
  assert.equal(age(hour).state, 'older');
  const noon = new Date(2026, 11, 18, 12).getTime();
  const next = (hours) => m.nextTry({ nextReadAt: new Date(noon + hours * hour).toISOString() }, noon);
  assert.match(next(1), /^Next try 1:00/);
  assert.match(next(24), /^Next try tomorrow, 12:00/);
  assert.match(next(48), /^Next try Dec 20, 12:00/);
  assert.equal(m.nextTry(find('current')), '');
});

test('profiles supply credential slots, collector diagnostics and the current and managed login flags', () => {
  assert.equal(find('current').tag, 'Default');
  assert.equal(find('default').profile.defaultClaude, true);
  assert.equal(find('managed').profile.managed, true);
  assert.match(m.removalDetail(find('managed').profile), /deleted/);
  assert.match(m.removalDetail(find('current').profile), /stays/);
  assert.equal(find('default').source.method, 'signin');
  assert.equal(find('gateway').source.method, 'env');
  assert.equal(find('gateway').scope, 'team_studio');
  assert.deepEqual(find('gateway').credentials, { gateway: 'AI_GATEWAY_STUDIO_KEY', team: 'VERCEL_TEAM_TOKEN' });
  assert.match(m.collectorHint(find('default'), [], now), /Last captured/);
  assert.match(m.collectorHint(find('field')), /Install/);
  assert.equal(JSON.parse(m.statusLineJson('example')).statusLine.command, 'example');
  assert.match(m.wrapperScript('example'), /example >\/dev\/null/);
  assert.equal(find('current').banked, 2);
  assert.match(find('current').credits[0].note, /^About \$16.80 at list price$/);
  for (const id of ['gamma', 'manus']) assert.equal(find(id).credits[0].note, undefined);
});

test('parts stay under their whole and independent balances and incomplete budgets keep their own units', () => {
  assert.equal(find('ocean').credits.length, 3);
  assert.equal(m.dollars(find('ocean')), 167);
  assert.equal(find('manus').credits.length, 1);
  assert.equal(find('manus').credits[0].parts[0].amount, 300);
  assert.equal(find('older').spends.length, 1);
  assert.equal(find('older').spend.parts[0].amount, 12);
  assert.equal(m.totals([find('older')]).spend, 166.3);
  assert.notEqual(find('older').credits[0].asOf, find('older').observedAt);
  assert.ok(find('older').includes[0].endsOn);
  assert.equal(find('older').includes[0].left, -10);
  assert.equal(m.share(find('xai').caps[0]), null);
  assert.equal(m.capValue(find('xai').caps[0]), '$150');
  assert.equal(m.capValue(find('insta').caps[0]), '$38.40 left');
  assert.equal(find('insta').caps[0].used, undefined);
  assert.equal(find('gateway').caps.length, 29);
  assert.equal(m.measuresLeftText(find('gateway')), '5 measures left out');
  assert.equal(m.measuresLeftText(find('boat')), '');
});

test('spend counts known whole periods once, promoting the next visible copy without changing the input', () => {
  const list = ['router', 'copy', 'ocean', 'currency'].map(find);
  const total = m.totals(list);
  assert.equal(total.spend, 88.1);
  assert.equal(total.readers, 1);
  assert.deepEqual(total.leftOut.map((item) => item.reason), ['sameAs', 'unknown_period', 'no_spend']);
  assert.match(total.left, /another currency.*without a period.*connected twice/);
  const accounts = [{ ...raw('router'), hidden: true }, raw('copy'), { ...raw('copy'), id: 'third' }];
  const promoted = read({ ...data.status, accounts });
  assert.deepEqual(promoted.visible.map((a) => a.sameAsId), [undefined, 'copy']);
  assert.equal(m.totals(promoted.accounts).spend, 88.1);
  assert.equal(m.totals(promoted.visible).spend, 88.1);
  assert.equal(accounts[1].sameAs, 'router');
});

test('only OpenRouter completed UTC days support a credit estimate, independently of graph gaps', () => {
  for (const [id, credit, spent] of [['router', 9.6, 88.1], ['router-team', 240, 170]]) {
    const account = find(id);
    assert.equal(account.credits.length, 1);
    assert.equal(account.credits[0].parts[0].label, 'Grant');
    assert.equal(m.basisText(account.credits[0]), 'Worked out by Subset');
    assert.equal(m.basisText(account.caps[0]), 'Reported');
    assert.equal(account.caps[0].limit, 150);
    assert.equal(account.spend.fullDays, 17);
    assert.equal(m.lasts(account), credit / (spent / 17));
  }
  const events = m.eventsFor(result.accounts, Infinity).filter((e) => e.kind !== 'quota');
  assert.deepEqual(events.map((e) => e.account.id), ['boat', 'router', 'ocean', 'insta', 'router-team']);
  assert.equal(events[0].detail, '$3.10 owed');
  assert.ok(events.filter((e) => e.estimate).every((e) => e.account.provider === 'openrouter'));
  assert.match(events[2].text, /First part expires/);
  for (const id of ['no-days', 'no-activity', 'older', 'boat', 'insta', 'ocean', 'xai', 'gateway', 'manus']) assert.equal(m.lasts(find(id)), null);
  const measures = structuredClone(raw('router').measures);
  const spend = measures.find((item) => item.type === 'spend');
  spend.periodEnd = new Date(now + m.DAY).toISOString();
  spend.periodStart = new Date(now - m.DAY / 2).toISOString();
  assert.equal(m.lasts(change('router', { measures })), null);
  spend.periodStart = new Date(now - m.DAY * 2.5).toISOString();
  spend.asOf = new Date(now - m.DAY).toISOString();
  assert.equal(change('router', { measures }).spend.fullDays, 1);
});

test('eight calendar dates keep the one three-day amount, zeros, correction, new period and unfinished date', () => {
  const { days, past } = find('insta').spend;
  assert.deepEqual(past, [1, 2, null, null, 4.2, 1.1, 3, 1]);
  assert.equal(graphs.daysHeld(past, 4, days), 3);
  assert.match(graphs.dayText(days[4]), /from Dec 13 to Dec 15.*4\.20.*calculated.*UTC/);
  assert.match(graphs.dayText(days[7]), /today so far/);
  const next = find('unlimited').spend;
  assert.equal(graphs.daysHeld(next.past, 4, next.days), 1);
  assert.equal(next.past[3], null);
  assert.equal(next.past[4], 1);
  assert.equal(find('boat').spend.past[3], null);
  assert.equal(find('hosting').spend.past[1], 0);
  assert.match(trends.spendTrend(find('hosting')).text, /reported.*America\/Los_Angeles/);
  assert.match(trends.spendTrend(find('router')).text, /no reading.*today so far/);
  assert.match(trends.balanceTrend(find('gamma')).text, /credits/);
  assert.equal(trends.spendTrend(find('gamma')), null);
  assert.equal(trends.balanceTrend(find('lab')), null);
  assert.equal(trends.trendLater(find('xai')), 'The graph starts with the next readings');
  assert.match(trends.balanceTrend(find('boat')).text, /owed/);
  assert.equal(trends.balanceTrend(find('insta')).marks.length, 1);
  assert.equal(trends.balanceTrend(find('insta')).series[0].points[2][1], null);
});

test('quota trends, reset marks and pace use the chosen percentage and retain the observed times', () => {
  const account = find('current');
  const used = trends.quotaTrend(account, '48h', 'used', undefined, now);
  const left = trends.quotaTrend(account, '48h', 'left', undefined, now);
  assert.equal(used.series[0].points.at(-1)[1], 42);
  assert.deepEqual(left.series[0].points.at(-1), [Date.parse(account.observedAt), 58]);
  assert.match(left.text, /58% left/);
  assert.ok(left.marks.some((mark) => mark.text === 'Reset'));
  assert.match(m.paceOf(account.quota[0], 'left').text, /30% left/);
  assert.equal(m.paceOf(find('side').quota[0], 'used'), null);
});

test('missing readings before a reset hold the last value and draw no slow climb', () => {
  const hour = 3_600_000;
  const account = { quota: [{ label: 'Weekly', past: [[now - 9 * hour, 60], [now - 8 * hour, 70], [now - hour, 5], [now, 8]] }] };
  for (const [percent, before, after] of [['left', 30, 95], ['used', 70, 5]]) {
    const [{ points, line }] = trends.quotaTrend(account, '48h', percent, undefined, now).series;
    assert.equal(points.length, 4, 'the readings stay as they are');
    assert.deepEqual(line, [points[0], points[1], { value: [now - hour - 1, before], symbol: 'none' }, [now - hour, after], points[3]]);
  }
});

test('two whole spends keep separate labels, times and periods, and a negative budget does not create a balance', () => {
  const [credit, grant, spend, budget] = raw('router').measures;
  const outside = { ...spend, id: 'outside', label: 'Unknown period', amount: 8, periodStart: null, periodEnd: null };
  const another = { ...spend, id: 'second', label: 'Second', amount: 5, asOf: raw('refused').observedAt };
  const item = change('router', { state: 'blocked', measures: [credit, grant, spend, outside, another, { ...budget, remaining: -1 }] });
  assert.equal(m.totals([item]).spend, spend.amount + 5);
  assert.equal(m.spendText(item.spends[1]).startsWith('No period given'), true);
  assert.equal(item.spends[2].asOf, another.asOf);
  assert.equal(m.lasts(item), null);
  assert.equal(m.capValue(item.caps[0]), 'Used up');
  assert.match(m.capSub(item.caps[0]), /-\$1.00 left/);
  assert.equal(m.eventsFor([item]).length, 0);
  assert.match(item.problem, /Requests are refused/);
});

test('the accounts of the signed-off pictures pass the status check and say in a few words what is wrong', () => {
  const picture = signedOffAccounts();
  const { accounts, leftOut } = readDashboard(picture.status, picture.history, signedOffTime, picture.measures, picture.profiles.profiles);
  assert.deepEqual([accounts.length, leftOut], [36, 2]);
  const states = Object.fromEntries(accounts.filter((item) => item.state !== 'ok').map((item) => [item.id, [item.state, item.why]]));
  assert.deepEqual(states, {
    side: ['blocked', 'limit reached'], research: ['signed-out', 'sign in again'], field: ['waiting', 'collector not installed'],
    older: ['older', 'Depot doesn’t answer'], 'no-bill': ['partly', 'credits not given'], boat: ['blocked', 'can’t start sandboxes'],
    refused: ['key-refused', 'make a new key'], currency: ['partly', 'spend in another currency'], rail: ['partly', 'unit not given'],
    'rail-team': ['blocked', 'over its limit'], 'rail-refused': ['key-refused', 'make a new key'],
    'router-team': ['partly', 'key can’t see spend'], 'gateway-lab': ['partly', 'quota not read'],
    waiting: ['waiting', undefined], missing: ['key-missing', undefined], 'gamma-lab': ['partly', 'credits not given'],
  });
  const spent = (id) => m.spendText(accounts.find((item) => item.id === id).spend);
  assert.equal(spent('boat'), 'Dec 1 to today, machine time at list price');
  assert.equal(spent('router'), 'Dec 1 to Dec 17');
  assert.equal(spent('hosting'), 'Dec 1 to Dec 17');
  assert.match(spent('insta'), /^Dec 1 to Dec 18, 1:00\sPM$/);
});

test('an amount from before a key stopped working is not in the total, and the copy whose key works counts instead', () => {
  const picture = signedOffAccounts();
  const see = (status) => readDashboard(status, picture.history, signedOffTime, picture.measures, picture.profiles.profiles).visible;
  const all = see(picture.status);
  const refused = all.find((item) => item.id === 'refused');
  assert.equal(m.uncounted(refused), '$7.70 from before the key stopped working');
  const sum = m.totals(all);
  assert.equal(sum.spend, m.totals(all.filter((item) => item.id !== 'refused')).spend);
  assert.equal(sum.readers, 11);
  assert.match(sum.left, /1 whose key was refused/);
  assert.equal(sum.categories.find((item) => item.id === 'hosting').spend, 184.6);

  const status = { ...picture.status, accounts: picture.status.accounts.map((item) => item.id === 'refused' ? { ...item, sameAs: 'hosting' }
    : item.id === 'hosting' ? { ...item, state: 'unauthorized', errors: refused.usage.errors } : item) };
  const swapped = see({ ...status, accounts: status.accounts.map((item) => item.id === 'refused' ? { ...item, state: 'ok', errors: [], nextReadAt: null } : item) });
  const [copy, original] = ['refused', 'hosting'].map((id) => swapped.find((item) => item.id === id));
  assert.deepEqual([copy.sameAsId, original.sameAsId, original.sameAs], [undefined, 'refused', 'Personal']);
  assert.equal(m.totals([copy, original]).spend, 7.7);
});

test('an invalid date in a spend note stays plain text and does not interrupt the dashboard', () => {
  const account = raw('hosting');
  const note = 'through 2026-13-01';
  const status = { ...data.status, accounts: [{ ...account, measures: [{ ...account.measures[0], note }] }, raw('ocean')] };
  assert.ok(isUsageStatus(status));
  const dashboard = read(status);
  assert.equal(dashboard.accounts[0].spend.note, note);
  assert.equal(dashboard.accounts[1].id, 'ocean');
});

test('a failed provider call keeps the specific blocked or partial explanation', () => {
  const boat = liveAccount({ ...raw('boat'), errors: [{ code: 'waiting', kind: 'rate_limited', message: 'Wait' }] },
    undefined, now, undefined, data.profiles.profiles.find((profile) => profile.id === 'boat'));
  assert.match(boat.problem, /^boat.dev says this account can’t start or run sandboxes/);
  assert.doesNotMatch(boat.problem, /last values/);
  const xai = liveAccount({ ...raw('xai'), state: 'partial',
    errors: [{ code: 'denied', kind: 'no_permission', message: 'Denied' }],
    missing: [{ measure: 'budget', reason: 'no_permission' }] },
  undefined, now, undefined, data.profiles.profiles.find((profile) => profile.id === 'xai'));
  assert.match(xai.problem, /^Budget: not allowed for this key/i);
  assert.doesNotMatch(xai.problem, /isn’t allowed to read usage/);
});

test('a retained expiring credit never claims that the provider reports no end date', () => {
  const ocean = change('ocean', { state: 'unauthorized', errors: raw('refused').errors });
  assert.equal(ocean.state, 'key-refused');
  assert.ok(ocean.credits.some((credit) => credit.expiresAt));
  assert.ok(!m.headlines({ provider: m.provider(ocean.provider), accounts: [ocean] })
    .some((entry) => entry.value === 'No end date'));
});

test('hidden duplicates show the original account name and never affect the visible total', () => {
  const dashboard = read({ ...data.status, accounts: [raw('router'), { ...raw('copy'), hidden: true }] });
  assert.equal(dashboard.accounts[1].sameAs, dashboard.accounts[0].name);
  assert.deepEqual(dashboard.visible.map((account) => account.id), ['router']);
  assert.equal(m.totals(dashboard.visible).spend, 88.1);
});

test('a filtered view counts one eligible copy when the original is outside the filter', () => {
  const copy = find('copy');
  const extra = { ...copy, id: 'extra', usage: { ...copy.usage, id: 'extra' } };
  const filtered = m.representatives([copy, extra]);
  assert.equal(m.totals(filtered).spend, 88.1);
  assert.equal(m.eventsFor(filtered).filter((event) => event.kind === 'credit').length, 1);
  assert.equal(copy.sameAsId, 'router');
  assert.equal(m.totals(m.representatives([copy, find('router')])).spend, 88.1);
});

test('reported zero budgets stay in the limits and keep the reported spend', () => {
  const budget = raw('gateway').measures.find((entry) => entry.type === 'budget');
  for (const used of [0, 1]) {
    const account = change('gateway', { measures: [{ ...budget, limit: 0, used, remaining: null }] });
    assert.equal(m.share(account.caps[0]), 100);
    assert.equal(m.limits([account])[0].amount, m.usd(used));
    assert.equal(m.limits([account])[0].of, 'of $0');
  }
});

test('a half used quota that runs out before its reset is among the limits, in the words of the provider page', () => {
  const at = (used) => change('current', { windows: [{ ...raw('current').windows[0], durationMinutes: 7 * 1440, usedPercent: used,
    remainingPercent: 100 - used, resetsAt: new Date(now + 5 * 86_400_000).toISOString() }] });
  const [fast] = m.limits([at(50)]);
  assert.equal(fast.early, 'Runs out in 2d');
  assert.equal(fast.early, m.paceOf(fast.account.quota[0], 'left').text);
  assert.equal(m.limits([at(10)])[0].early, undefined);
});

test('quota values retain fractional room and use actual thresholds', () => {
  for (const used of [0.4, 84.6, 99.6, 100]) {
    const window = { ...raw('current').windows[0], usedPercent: used, remainingPercent: 100 - used };
    const account = change('current', { windows: [window] });
    assert.equal(account.quota[0].used, used);
    assert.equal(m.eventsFor([account]).some((event) => event.kind === 'quota'), used >= 85);
  }
  assert.equal(m.percentText(99.6), '>99%');
  assert.equal(m.percentText(0.4), '<1%');
  assert.equal(m.percentText(100), '100%');
});

test('a retained spend cannot forecast current credit exhaustion', () => {
  const account = raw('router');
  const [credit, , spend] = account.measures;
  const observation = new Date(now - 2 * m.DAY).toISOString();
  const item = change('router', { observedAt: new Date(now).toISOString(),
    measures: [credit, { ...spend, asOf: observation }] });
  assert.equal(item.spend.asOf, observation);
  assert.ok(item.spend.fullDays > 0);
  assert.equal(m.lasts(item), null);
  assert.ok(!m.eventsFor([item]).some((event) => event.estimate));
});

test('recent order finds the latest increase even when that window is absent from the current response', async () => {
  const { sorted } = await load('order');
  const first = change('current', { windows: [] });
  const second = find('side');
  const points = (end) => [[end - 60_000, 5], [end, 8]];
  const history = { series: {
    [first.id]: { disappeared: points(now - 300_000) },
    [second.id]: { other: points(now - 3_600_000) },
  } };
  assert.deepEqual(sorted([second, first], 'recent', history, now).map(({ id }) => id), [first.id, second.id]);
});

test('an account whose collector has not run yet waits for its program, and only a real missing answer says so', () => {
  const missing = { code: 'snapshot_read_failed', kind: 'bad_answer', message: 'Could not read the configured snapshot file.' };
  const shown = (error, collector, provider = 'claude-code', patch = {}) => liveAccount({ id: 'one', provider, label: 'Work', source: 'Claude Code status-line snapshot', plan: null, observedAt: null,
    state: 'unavailable', windows: [], resetCredits: null, errors: [error], ...patch }, undefined, now, undefined, { id: 'one', provider, label: 'Work', collector });
  const fresh = { state: 'installed', settingsFile: '~/example/settings.json', chained: false, lastRun: null };
  for (const [provider, name] of [['claude-code', 'Claude Code'], ['antigravity', 'Antigravity CLI']]) for (const error of [missing, { code: 'claude_awaiting_snapshot', message: 'Signed in.' }]) {
    const account = shown(error, fresh, provider);
    assert.deepEqual([account.state, account.waitsFor, m.stateText(account), account.why], ['waiting', name, `Waiting for ${name}`, undefined]);
    assert.equal(m.problemText(account), `Waiting for ${name}. Restart it and send one message; the numbers then appear here.`);
  }
  for (const account of [shown({ ...missing, code: 'invalid_snapshot' }, fresh), shown(missing, { ...fresh, lastRun: { at: new Date(now).toISOString(), result: 'saved' } }),
    shown({ code: 'claude_request_failed', kind: 'provider_down', message: 'Could not read.' }, fresh), shown(missing, { ...fresh, state: 'replaced' })]) {
    assert.deepEqual([account.state, account.waitsFor, m.stateText(account)], ['down', undefined, 'No answer']);
  }
});

test('an account that reads a sign-in says that the sign-in was refused, never that a key is to be made', () => {
  const tools = Object.values(catalog).filter(({ signIn }) => signIn !== 'env-key');
  assert.equal(tools.length, 11);
  const refused = (provider, message, patch = {}) => ({ id: 'one', provider, label: 'Work', source: 'Local sign-in', plan: null, observedAt: null,
    state: 'unauthorized', windows: [], resetCredits: null, errors: [{ code: 'example_unauthorized', kind: 'key_rejected', message }], ...patch });
  const values = { observedAt: new Date(now - 7_200_000).toISOString(), windows: raw('current').windows };
  for (const { id, credentials } of tools) for (const patch of [{}, values]) {
    const profile = { id: 'one', provider: id, label: 'Work' };
    for (const given of [profile, undefined]) {
      const account = liveAccount(refused(id, 'The service rejected this sign-in. Open the tool to sign in again.', patch), undefined, now, undefined, given);
      assert.deepEqual([account.state, m.STATE[account.state].label, account.why], ['sign-in-refused', 'Sign-in refused', 'sign in again'], id);
      assert.equal(account.problem, 'The service rejected this sign-in. Open the tool to sign in again.');
      assert.equal(m.needsKey(account), false);
      assert.equal(m.outdated(account), true);
    }
    const status = { schemaVersion: 1, accounts: [refused(id, 'The service rejected this sign-in.', values)] };
    assert.match(usageText(status, new Date(now)), /; Sign-in refused/);
    if (!credentials.length) continue;
    // The same tool read with a key: its message names the key, also where the page has no profile to look at.
    const keyed = refused(id, 'The service rejected this key. Check the key and restart Subset.', patch);
    const variable = credentials[0].suggestedEnv;
    for (const given of [{ ...profile, credentials: { [credentials[0].slot]: variable } }, undefined]) {
      const account = liveAccount(keyed, undefined, now, undefined, given);
      assert.deepEqual([account.state, account.why], ['key-refused', 'make a new key'], id);
    }
    assert.match(usageText({ schemaVersion: 1, accounts: [{ ...keyed, ...values }] }, new Date(now)), /; Key refused/);
  }
  // Nobody is signed in: that is not a refusal.
  for (const [provider, code] of [['amp', 'amp_signed_out'], ['codex-chatgpt', 'unauthorized']]) {
    const account = liveAccount(refused(provider, 'Not signed in.', { errors: [{ code, kind: 'key_rejected', message: 'Not signed in.' }] }), undefined, now);
    assert.deepEqual([account.state, account.why], ['signed-out', 'sign in again']);
  }
});
