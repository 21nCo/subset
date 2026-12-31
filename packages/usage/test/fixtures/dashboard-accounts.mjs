// The same wire data can be served to a browser or passed through the agent bridge.
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const date = (ms) => iso(ms).slice(0, 10);
const shift = (day, offset) => date(Date.parse(day) + offset * DAY);
const calendar = (now, timeZone) => new Intl.DateTimeFormat('sv-SE', { timeZone, month: '2-digit', day: '2-digit', year: 'numeric' }).format(now);
export const previewTime = Date.UTC(2026, 11, 18, 12);
const credit = (amount, extra) => ({ type: 'credit', id: 'credit', label: 'Credits', unit: 'USD', amount,
  basis: 'provider-reported', expiresAt: null, ...extra });
const budget = (limit, used, extra) => ({ type: 'budget', id: 'budget', label: 'Budget', unit: 'USD',
  basis: 'provider-reported', limit, used, remaining: null, period: 'month', resetsAt: null, covers: 'Account', atLimit: 'stops', ...extra });
const entitlement = (included, remaining, extra) => ({ type: 'entitlement', id: 'plan', label: 'Included usage',
  basis: 'provider-reported', unit: 'USD', included, remaining, renewsAt: null, ...extra });
const missing = (measure, reason, note) => ({ measure, reason, ...(note ? { note } : {}) });
const none = (measure, note) => missing(measure, 'no_figure', note);
const failure = (state, kind) => ({ state, observedAt: null, errors: [{ code: kind, kind, message: 'Could not read usage.' }] });

export function dashboardAccounts(now = previewTime, { omitted = 0, many = false, future = true } = {}) {
  const at = (days) => iso(now + days * DAY);
  const today = Date.parse(date(now));
  const periodStart = iso(today - 17 * DAY), periodEnd = iso(today + 14 * DAY);
  const spend = (amount, extra) => ({ type: 'spend', id: 'spend', label: 'Spend', unit: 'USD', amount,
    basis: 'provider-reported', periodStart, periodEnd, ...extra });
  const quota = (limitId, usedPercent, durationMinutes = 300, hours = 2, label = limitId) => ({
    limitId, label, usedPercent, remainingPercent: 100 - usedPercent, durationMinutes, resetsAt: at(hours / 24),
    kind: 'provider-reported-quota', remainingKind: 'calculated-estimate',
  });
  const windows = (hour, week) => [quota('five_hour', hour), quota('seven_day', week, 10080, 72)];
  const resets = { availableCount: 2, earliestExpiry: at(19), credits: [26, 19].map((end) =>
    ({ title: 'Full reset', description: null, grantedAt: at(end - 30), expiresAt: at(end) })) };
  const accounts = [], profiles = [], variables = {};
  const add = (id, provider, label, extra = {}, credentials, profile = {}) => {
    accounts.push({ id, provider, label, plan: null, source: credentials ? 'Usage API' : 'CLI sign-in', state: 'ok',
      observedAt: at(-2 / 1440), windows: [], resetCredits: null, errors: [], ...extra });
    profiles.push({ id, provider, label, managed: false, current: false, ...(credentials ? { credentials } : {}), ...profile });
    for (const [slot, name] of Object.entries(credentials ?? {})) {
      const options = variables[provider] ??= {};
      if (id !== 'missing') (options[slot] ??= []).push(name);
    }
  };
  const collector = { state: 'installed', settingsFile: '~/example/settings.json', chained: true,
    installedAt: at(-3), lastRun: { at: at(-.01), result: 'saved' } };
  add('current', 'codex-chatgpt', 'Personal', { email: 'avery@example.com', plan: 'Pro 20x', alsoIn: ['opencode', 'pi'],
    windows: windows(42, 61), resetCredits: resets,
    balances: [{ label: 'Credits', kind: 'provider-reported-balance', currency: 'credits', amount: 420 }] }, null, { current: true });
  add('managed', 'codex-chatgpt', 'Studio', { email: 'avery@studio.example', plan: 'Business', windows: windows(8, 23) }, null, { managed: true });
  add('side', 'codex-chatgpt', 'Side project', { state: 'blocked', ordinaryUsageAllowed: false, windows: windows(100, 91),
    errors: [{ code: 'ordinary_usage_denied', message: 'ChatGPT says this account has reached its limit.' }], resetCredits: resets });
  add('default', 'claude-code', 'Personal', { pinned: true, alsoIn: ['omp'], plan: 'Max 20x', email: 'avery@example.com',
    windows: [...windows(37, 72), quota('seven_day_opus', 88, 10080, 72)],
    spend: { kind: 'provider-reported-spend', label: 'Extra usage', currency: 'USD', used: 18.4, limit: 50, includedUsed: null, periodStart, periodEnd } },
    null, { collector, defaultClaude: true, collectCommand: 'example-collector', claudeConfigDir: '~/example' });
  add('studio', 'claude-code', 'Studio', { windows: windows(12, 34), plan: 'Team Premium 5x' });
  add('research', 'claude-code', 'Research', { state: 'unauthorized', observedAt: at(-2), windows: windows(55, 48),
    errors: [{ code: 'signed_out', message: 'Sign in again in Claude Code.' }] });
  add('field', 'claude-code', 'Field notes', { state: 'unavailable', observedAt: null, source: 'Claude status-line snapshot',
    errors: [{ code: 'claude_awaiting_snapshot', message: 'Install the collector to read this account.' }] }, null,
    { collector: { ...collector, state: 'not-installed', lastRun: null }, collectCommand: 'example-collector' });
  add('cursor', 'cursor-local', 'Personal', { plan: 'Ultra', windows: ['Total usage', 'Auto + Composer', 'API usage']
    .map((label, index) => quota(label, [64, 41, 78][index], 43200, 300)) });
  add('anti', 'antigravity', 'Personal', { windows: [quota('gemini-5h', 21), quota('3p-5h', 12), quota('gemini-week', 40, 10080), quota('3p-week', 67, 10080)] }, null, { collector });
  add('factory', 'factory-droid', 'Studio', { windows: [...windows(15, 31), quota('monthly', 44, 43200),
    quota('core_hour', 3), quota('core_week', 9, 10080), quota('core_month', 12, 43200)], measures: [credit(25)] }, { key: 'FACTORY_STUDIO_KEY' });
  add('amp', 'amp', 'Personal', { measures: [credit(7.8)] });
  add('devin', 'devin', 'Studio', { windows: windows(90, 50) }, { key: 'DEVIN_STUDIO_KEY' });
  add('go', 'opencode', 'Personal', { plan: 'Go', windows: [...windows(18, 52), quota('monthly', 71, 43200)] });

  add('older', 'depot', 'Studio', { observedAt: at(-.3), staleAfterMs: 3600000, plan: 'Yearly contract',
    measures: [credit(310, { asOf: at(-.4) }), spend(166.3, { note: 'estimate' }),
      spend(12, { id: 'due', label: 'Amount due', partOf: 'spend' }), entitlement(500, -10, { label: 'Contract', endsOn: date(now + DAY * 74) })] }, { org: 'DEPOT_STUDIO_TOKEN' });
  add('no-bill', 'depot', 'Northwind', { measures: [credit(50)], missing: [none('spend', 'no open bill yet'), missing('entitlement', 'plan_required')] }, { org: 'DEPOT_NORTHWIND_TOKEN' });
  add('boat', 'boat', 'Personal', { state: 'blocked', plan: 'Starter', measures: [credit(-3.1, { label: 'Wallet' }),
    spend(79.2, { note: 'machine time at list price' }), entitlement(100, 0, { unit: 'hours', label: 'Machine hours', renewsAt: periodEnd })] }, { key: 'BOAT_USAGE_KEY' });
  add('unlimited', 'boat', 'Studio', { missing: [none('credit', 'unlimited account, no wallet')], measures: [spend(5)] }, { key: 'BOAT_STUDIO_KEY' });
  add('insta', 'instabox', 'Studio', { plan: 'Team', measures: [credit(60, { expiresAt: at(12), expiryCovers: 'earliest' }),
    spend(54.9, { asOf: at(-.04) }), budget(null, null, { remaining: 38.4 }), entitlement(50, 12)] }, { key: 'INSTABOX_STUDIO_KEY' });
  add('lab', 'instabox', 'Lab', { measures: [credit(4.2), spend(6.2), entitlement(10, 5)], missing: [none('budget', 'no limit set')] }, { key: 'INSTABOX_LAB_KEY' });
  add('refused', 'vercel', 'Personal', { ...failure('unauthorized', 'key_rejected'), observedAt: at(-2), nextReadAt: at(5 / 1440),
    measures: [spend(7.7, { label: 'Billed', asOf: at(-2) })] }, { team: 'VERCEL_TOKEN' }, { scope: 'team_personal' });
  add('hosting', 'vercel', 'Studio', { staleAfterMs: 43200000, observedAt: at(-10 / 1440), measures: [spend(184.6, { label: 'Billed' })] }, { team: 'VERCEL_STUDIO_TOKEN' }, { scope: 'team_studio' });
  add('currency', 'vercel', 'Northwind', { state: 'partial', missing: [missing('spend', 'other_currency')] }, { team: 'VERCEL_NORTHWIND_TOKEN' }, { scope: 'team_northwind' });
  add('no-charges', 'vercel', 'Lab', { missing: [none('spend', 'no charges yet')] }, { team: 'VERCEL_LAB_TOKEN' }, { scope: 'team_lab' });
  for (const [id, label, state] of [['rail', 'Personal', 'partial'], ['rail-team', 'Studio', 'blocked']]) {
    add(id, 'railway', label, { state, plan: 'Pro', missing: ['credit', 'spend', 'budget'].map((kind) => missing(kind, 'unknown', 'Railway gives no unit.')) },
      { workspace: 'RAILWAY_' + label.toUpperCase() + '_TOKEN' }, { scope: id });
  }
  add('ocean', 'digitalocean', 'Studio', { measures: [credit(142, { label: 'Trial credit', expiresAt: at(9), expiryCovers: 'earliest' }),
    credit(20, { id: 'prepaid', label: 'Prepaid' }), credit(5, { id: 'promo', label: 'Promo' }),
    spend(28.8, { periodStart: null, periodEnd: null }), budget(40, null, { atLimit: 'message' })] }, { token: 'DIGITALOCEAN_BILLING_TOKEN' });
  const router = (left, spent) => ({ measures: [credit(left, { basis: 'calculated', label: 'Balance' }),
    credit(1, { id: 'grant', partOf: 'credit', label: 'Grant' }), spend(spent, { periodEnd: iso(today), basis: 'calculated' }),
    budget(150, null, { label: 'Workspace budget' })] });
  add('router', 'openrouter', 'Personal', { pinned: true, ...router(9.6, 88.1) }, { key: 'OPENROUTER_BILLING_KEY' }, { scope: 'personal' });
  add('router-team', 'openrouter', 'Studio', router(240, 170), { key: 'OPENROUTER_STUDIO_KEY' }, { scope: 'studio' });
  add('copy', 'openrouter', 'Personal copy', { sameAs: 'router', ...router(9.6, 88.1) }, { key: 'OPENROUTER_COPY_KEY' });
  add('no-days', 'openrouter', 'First day', { measures: [credit(25)], missing: [none('spend', 'no completed day yet'), missing('budget', 'needs_scope')] }, { key: 'OPENROUTER_CLIENT_KEY' });
  add('no-activity', 'openrouter', 'Lab', { measures: [credit(10)], missing: [{ ...missing('spend', 'no_permission'), optional: true }, missing('budget', 'none_set')] }, { key: 'OPENROUTER_LAB_KEY' });
  const budgets = Array.from({ length: 34 }, (_, index) => budget(100, 88, { id: 'cap-' + index, label: 'Budget ' + index }));
  add('gateway', 'vercel-ai-gateway', 'Studio', { measures: [credit(41.2), ...budgets.slice(0, 29)], measuresLeftOut: budgets.length - 29,
    windows: [quota('pass', 46, 300, 2, 'Token pass')] }, { gateway: 'AI_GATEWAY_STUDIO_KEY', team: 'VERCEL_TEAM_TOKEN' }, { scope: 'team_studio' });
  add('gateway-lab', 'vercel-ai-gateway', 'Lab', { state: 'partial', measures: [credit(5), entitlement(null, 14)],
    missing: [missing('budget', 'needs_second_key'), missing('quota', 'failed')] }, { gateway: 'AI_GATEWAY_LAB_KEY' });
  add('waiting', 'xai', 'Studio', { ...failure('unavailable', 'rate_limited'), nextReadAt: at(1) }, { management: 'XAI_MANAGEMENT_KEY' }, { scope: 'studio' });
  add('missing', 'xai', 'Research', failure('unauthorized', 'missing_key'), { management: 'XAI_RESEARCH_KEY' }, { scope: 'research' });
  add('xai', 'xai', 'Team', { measures: [credit(63.5), spend(48.2), budget(150, null)] }, { management: 'XAI_TEAM_KEY' }, { scope: 'team' });
  add('gamma', 'gamma', 'Studio', { plan: 'Ultra', measures: [credit(4120, { unit: 'credits' })], missing: [missing('spend', 'not_offered')] }, { key: 'GAMMA_API_KEY' });
  add('gamma-lab', 'gamma', 'Lab', { state: 'partial', missing: [missing('credit', 'unknown')] }, { key: 'GAMMA_LAB_KEY' });
  add('manus', 'manus', 'Personal', { measures: [credit(1240, { unit: 'credits' }), credit(300, { id: 'free', unit: 'credits', label: 'Free', partOf: 'credit' }),
    entitlement(4000, null, { unit: 'credits', renewsAt: periodEnd })] }, { key: 'MANUS_API_KEY' });
  add('hidden', 'manus', 'Studio', { hidden: true, pinned: true, measures: [credit(17800, { unit: 'credits' })] }, { key: 'MANUS_STUDIO_KEY' });
  if (many) {
    for (const label of ['Client one', 'Client two', 'Client three', 'Design', 'Writing', 'Night runs', 'Spare'])
      add('extra-' + accounts.length, 'claude-code', label, { windows: windows(60, 30), plan: 'Pro' });
  } else {
    for (const [state, kind] of [['unauthorized', 'no_permission'], ['unavailable', 'wrong_scope'], ['unsupported', 'plan_required'],
      ['unavailable', 'provider_down'], ['unavailable', 'timeout'], ['unavailable', 'bad_answer']]) {
      add(kind, 'xai', kind.replaceAll('_', ' '), failure(state, kind), { management: 'XAI_' + kind.toUpperCase() + '_KEY' }, { scope: 'test' });
    }
  }
  if (future) accounts.push({ id: 'future', provider: 'future-provider', label: 'New service', state: 'ok',
    source: 'Usage API', plan: null, observedAt: at(0), windows: [], resetCredits: null, errors: [], measures: [credit(10)] });
  for (let index = 0; index < omitted; index++) accounts.push({ ...accounts[0] });

  const history = { schemaVersion: 1, series: {} };
  for (const account of accounts.filter((item) => item.windows?.length)) {
    history.series[account.id] = Object.fromEntries(account.windows.map((window) => [
      window.limitId + '\u0000' + window.label,
      Array.from({ length: 384 }, (_, i) => [Date.parse(account.observedAt) - (383 - i) * 1800000,
        i === 383 ? window.usedPercent : Math.round(((i + 1) % Math.min(336, window.durationMinutes / 30)) * .53) % 101]),
    ]));
  }
  const measures = { schemaVersion: 1, series: {} };
  const line = (id, values, unit = 'USD') => {
    const local = calendar(now);
    (measures.series[id] ??= {}).credit = { type: 'credit', unit, days: values.flatMap((amount, index) => {
      const day = shift(local, index - 7);
      return amount === null ? [] : [{ date: day, amount, at: index === 7 ? iso(now) : new Date(day + 'T12:00:00').toISOString() }];
    }) };
  };
  const bars = (id, values, { basis = 'calculated', zone = 'UTC', gap } = {}) => {
    const end = calendar(now, zone);
    (measures.series[id] ??= {}).spend = { type: 'spend', unit: 'USD', timeZone: zone, base: null, last: null,
      days: values.flatMap((amount, index) => {
        const day = shift(end, index - 7);
        return amount === undefined ? [] : [{ date: day, amount, basis, ...(index === gap ? { fromDate: shift(day, -2) } : {}) }];
      }) };
  };
  line('insta', [31, 26, null, 20, 15, 65, 61, 60]);
  line('lab', [null, null, null, null, null, null, null, 4.2]);
  line('boat', [10, 8, 6, 5, 4, 2, -1, -3.1]);
  line('gamma', [5000, 4900, 4800, 4700, 4600, 4510, 4200, 4120], 'credits');
  line('router', [28, 25, 22, 18, 17, 15, 12, 9.6]);
  bars('insta', [1, 2, undefined, undefined, 4.2, 1.1, 3, 1], { gap: 4 });
  bars('boat', [1, 2, 3, null, 4, 5, 6, 7]);
  bars('router', [4, 5, 4, 6, 5, 2, 8, undefined], { basis: 'reported' });
  bars('hosting', [3, 0, 1, 4, 3, 1, 2, undefined], { basis: 'reported', zone: 'America/Los_Angeles' });
  bars('unlimited', [3, 5, 6, undefined, 1, 0, 3, 1]);
  const series = measures.series.unlimited.spend;
  series.base = { at: at(-1), date: date(now - DAY), amount: 4, periodStart: iso(today - 3 * DAY) };
  series.last = { at: at(0), date: date(now), amount: 5, periodStart: series.base.periodStart };
  accounts.find((item) => item.id === 'unlimited').measures[0].periodStart = series.base.periodStart;
  return { status: { schemaVersion: 1, viewId: 'subset.usage.dashboard@1', generatedAt: iso(now), accounts },
    history, measures, profiles: { profiles }, variables, preferences: { localCredentials: true, localCredentialsChosen: true },
    logins: { pi: [{ kind: 'chatgpt', email: 'avery@example.com' }], omp: [{ kind: 'claude', entryId: 'example' }],
      opencode: [{ kind: 'opencode-go' }], hermes: [] } };
}
export const status = (now, options) => dashboardAccounts(now, options).status;
export const profiles = (now, options) => dashboardAccounts(now, options).profiles;
export const history = (now) => dashboardAccounts(now).history;
export const measureHistory = (now) => dashboardAccounts(now).measures;
