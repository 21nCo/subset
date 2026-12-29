// The made-up accounts of the signed-off design, as the service would send them, so a page can be laid beside its picture.
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const date = (ms) => iso(ms).slice(0, 10);
export const signedOffTime = Date.UTC(2026, 11, 18, 14, 20);
const seeded = (text) => [...text].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
const cents = (value) => Math.round(value * 100) / 100;

/** A reading every half hour for eight days: up while someone works, back to nothing at each reset, and none on the third day. */
function moved(now, label, used, resetsInH, hours) {
  const seed = seeded(label) + used * 7;
  const some = (n) => { const x = Math.sin(seed + n * 12.9898) * 43758.5453; return x - Math.floor(x); };
  const busy = (time) => {
    const at = new Date(time), hour = at.getHours(), day = Math.floor(time / DAY);
    return hour < 8 || hour > 21 ? 0 : (hour < 19 ? 1 : .35) * ([0, 6].includes(at.getDay()) ? .3 : 1) * (.25 + some(day * 48 + hour) * 1.5);
  };
  const midnight = Math.floor(now / DAY) * DAY, offFrom = midnight - 5 * DAY + HOUR, offTo = midnight - 4 * DAY + 7 * HOUR;
  const start = now + ((resetsInH ?? hours / 2) - hours) * HOUR, first = now - 8 * DAY;
  const run = (time) => Math.floor((time - start) / (hours * HOUR));
  const from = start + Math.min(0, run(first)) * hours * HOUR;
  const peaks = new Map(), sums = new Map(), out = [];
  for (let time = from; time < now; time += HOUR / 2) sums.set(run(time), (sums.get(run(time)) ?? 0) + busy(time));
  const peak = (index) => {
    if (!peaks.has(index)) peaks.set(index, index === 0 ? used : hours > 24 ? 45 + some(index + 9) * 50
      : Math.min(100, (sums.get(index) ?? 0) * (4 + some(index + 9) * 9)));
    return peaks.get(index);
  };
  let index = NaN, sum = 0;
  for (let time = from; time <= now; time += HOUR / 2) {
    if (run(time) !== index) { index = run(time); sum = 0; }
    const value = Math.round(peak(index) * sum / Math.max(.001, sums.get(index) ?? 0) * 10) / 10;
    sum += busy(time);
    if (time >= first && !(time > offFrom && time < offTo)) out.push([time, Math.min(100, value)]);
  }
  return [...out.filter(([time]) => time < now), [now, used]];
}

// Eight days, today last. The computer was off on the third, so nothing was read that day.
const RHYTHM = [1.3, .7, 1.6, 1.1, .3, .2, 1.5, 1.3], OFF = 2, NOW = 7;
/** Balances that went up: which day, and by how much. */
const TOPUPS = { 'instabox Studio': [5, 50], 'openrouter Studio': [4, 100] };
/** Days Subset has known an account, where it is not all eight. */
const KNOWN = { 'instabox Lab': 1, 'vercel-ai-gateway Lab': 4 };

export function signedOffAccounts(now = signedOffTime, { omitted = 2, many = false } = {}) {
  const today = new Date(now), month = today.getUTCMonth(), year = today.getUTCFullYear();
  const midnight = Math.floor(now / DAY) * DAY;
  const monthStart = iso(Date.UTC(year, month, 1)), monthEnd = iso(Date.UTC(year, month + 1, 1));
  const at = (hours) => iso(now + hours * HOUR), clock = (hour, minute = 0, day = 0) => iso(midnight + day * DAY + hour * HOUR + minute * MINUTE);
  const history = { schemaVersion: 1, series: {} }, measures = { schemaVersion: 1, series: {} };
  const accounts = [], profiles = [], variables = {};
  const q = (label, used, resetsInH, limitId, hours) => ({ limitId, label, usedPercent: used, remainingPercent: 100 - used,
    durationMinutes: hours ? hours * 60 : null, resetsAt: resetsInH === null ? null : at(resetsInH),
    kind: 'provider-reported-quota', remainingKind: 'calculated-estimate' });
  const credit = (label, amount, rest = {}) => ({ type: 'credit', id: label.toLowerCase(), label, unit: 'USD', amount, basis: 'provider-reported', expiresAt: null, ...rest });
  const spend = (amount, rest = {}) => ({ type: 'spend', id: 'spend', label: 'Spend', unit: 'USD', amount, basis: 'provider-reported',
    periodStart: monthStart, periodEnd: monthEnd, ...rest });
  // Vercel counts its billing period in Los Angeles days.
  const pacific = { periodStart: iso(Date.UTC(year, month, 1, 8)), periodEnd: iso(Date.UTC(year, month + 1, 1, 8)) };
  const cap = (label, used, limit, atLimit = 'stops', rest = {}) => ({ type: 'budget', id: label.toLowerCase(), label, unit: 'USD', basis: 'provider-reported',
    limit, used, remaining: limit === null || used === null ? null : cents(limit - used), period: 'month', resetsAt: monthEnd, covers: 'Account', atLimit, ...rest });
  const plan = (label, remaining, included, unit = 'USD', renewsAt = monthEnd) => ({ type: 'entitlement', id: label.toLowerCase(), label, basis: 'provider-reported',
    unit, included, remaining, renewsAt });
  const failed = (state, kind, rest) => ({ state, errors: [{ code: kind, kind, message: 'Could not read usage.' }], ...rest });
  const none = [{ measure: 'budget', reason: 'none_set' }];

  function days(account, spent) {
    const first = account.measures.find((item) => item.type === 'credit'), money = account.measures.find((item) => item.type === 'spend');
    if (!account.observedAt || (!first && !money?.amount)) return;
    const key = `${account.provider} ${account.label === 'Personal copy' ? 'Personal' : account.label}`, seed = seeded(key);
    const reported = ['openrouter', 'vercel'].includes(account.provider), since = 8 - (KNOWN[key] ?? 8);
    const late = spent.late ?? 0, usual = money ? money.amount / Math.max(1, today.getUTCDate() - late)
      : Math.abs(first.amount) * (first.unit === 'USD' ? .09 : .012);
    const each = RHYTHM.map((_, day) => usual * RHYTHM[(day + seed) % 8] * (day === NOW ? .5 : 1));
    const entry = measures.series[account.id] = {};
    if (money?.amount > 0) {
      const values = each.map((value, day) => reported ? day > NOW - late ? null : cents(value)
        : day === OFF || (day <= since && since > 0) ? null : cents(value + (day === OFF + 1 ? each[OFF] : 0)));
      entry[money.id] = { type: 'spend', unit: 'USD', timeZone: account.provider === 'vercel' ? 'America/Los_Angeles' : 'UTC', base: null, last: null,
        days: values.flatMap((amount, day) => amount === null ? [] : [{ date: date(now + (day - NOW) * DAY), amount, basis: reported ? 'reported' : 'calculated',
          ...(!reported && day === OFF + 1 ? { fromDate: date(now + (OFF - NOW) * DAY) } : {}) }]) };
    }
    if (first) {
      const [up, by] = TOPUPS[key] ?? [-1, 0];
      const line = [];
      let left = first.amount;
      for (let day = NOW; day >= 0; day--) {
        if (day !== OFF && day >= since) line.unshift({ date: date(now + (day - NOW) * DAY), at: day === NOW ? iso(now) : iso(midnight + (day - NOW) * DAY + 12 * HOUR),
          amount: first.unit === 'USD' ? cents(left) : Math.round(left) });
        left += each[day] - (day === up ? by : 0);
      }
      entry[first.id] = { type: 'credit', unit: first.unit, days: line };
    }
  }

  const add = (id, provider, label, source, rest = {}, { credentials, late, ...profile } = {}) => {
    const { readMinAgo = 2, ...more } = rest;
    const account = { id, provider, label, plan: null, source, state: 'ok', staleAfterMs: 3_600_000,
      observedAt: readMinAgo === null ? null : iso(now - readMinAgo * MINUTE), windows: [], resetCredits: null, errors: [], measures: [], ...more };
    accounts.push(account);
    profiles.push({ id, provider, label, managed: false, current: false, ...(credentials ? { credentials } : {}), ...profile });
    for (const [slot, name] of Object.entries(credentials ?? {})) {
      if (rest.errors?.[0]?.kind !== 'missing_key') ((variables[provider] ??= {})[slot] ??= []).push(name);
    }
    if (account.windows.length) history.series[id] = Object.fromEntries(account.windows.map((window) => {
      const reset = window.resetsAt ? (Date.parse(window.resetsAt) - now) / HOUR : null;
      return [`${window.limitId}\u0000${window.label}`, moved(now, window.label, window.usedPercent, reset, (window.durationMinutes ?? 1440) / 60)];
    }));
    days(account, { late });
  };
  const key = (name, slot = 'key', rest = {}) => ({ credentials: { [slot]: name }, ...rest });
  const five = (used, hours, id = 'five_hour', label = '5-hour') => q(label, used, hours, id, 5);
  const week = (used, hours, id = 'seven_day', label = 'Weekly') => q(label, used, hours, id, 168);
  const month30 = (label, used, hours, id = 'monthly') => q(label, used, hours, id, 720);
  const codex = (a, b, c, d) => [five(a, b, 'codex'), week(c, d, 'codex')];
  const banked = (list) => ({ availableCount: list.length, earliestExpiry: iso(midnight + list[0][1] * DAY),
    credits: list.map(([from, to]) => ({ title: 'Full reset', description: null, grantedAt: iso(midnight + from * DAY), expiresAt: iso(midnight + to * DAY) })) });
  const collector = (state, ran) => ({ state, settingsFile: '~/example/settings.json', chained: true,
    ...(ran ? { installedAt: at(-72), lastRun: { at: ran, result: 'saved' } } : { lastRun: null }) });

  add('current', 'codex-chatgpt', 'Personal', 'Codex CLI, ~/.codex', { email: 'avery@example.com', plan: 'Pro 20x', alsoIn: ['opencode', 'pi'],
    windows: codex(42, 2.4, 61, 88), resetCredits: banked([[-11, 19], [-4, 26]]),
    measures: [credit('Credits', 420, { unit: 'credits' })] }, { current: true });
  add('managed', 'codex-chatgpt', 'Studio', 'Codex CLI, ~/.codex-studio', { email: 'avery@studio.example', plan: 'Business', windows: codex(8, 4.1, 23, 130) }, { managed: true });
  add('side', 'codex-chatgpt', 'Side project', 'Codex CLI, ~/.codex-side', { email: 'side@example.com', plan: 'Plus', state: 'blocked', ordinaryUsageAllowed: false,
    errors: [{ code: 'rate_limit_reached', message: 'ChatGPT says this account has reached its limit.' }], resetCredits: banked([[-24, 6]]), windows: codex(100, 1.2, 91, 40) });
  add('default', 'claude-code', 'Personal', 'Claude Code, ~/.claude', { email: 'avery@example.com', plan: 'Max 20x', pinned: true, alsoIn: ['omp'],
    windows: [five(37, 3.1), week(72, 61), week(88, 61, 'seven_day_opus', 'Weekly Opus')],
    measures: [spend(18.4), cap('Extra usage', 18.4, 50)] }, { defaultClaude: true, claudeConfigDir: '~/.claude', collector: collector('installed', clock(14, 18)) });
  add('studio', 'claude-code', 'Studio', 'Claude Code, ~/.claude-studio', { email: 'avery@studio.example', plan: 'Team Premium 5x',
    windows: [five(12, 1.8), week(34, 112)], measures: [spend(0)], missing: none });
  add('research', 'claude-code', 'Research', 'Claude Code, ~/.claude-research', { email: 'research@example.com', plan: 'Pro', state: 'unauthorized', readMinAgo: 2990,
    errors: [{ code: 'signed_out', message: 'This sign-in ended. Run `/login` in Claude Code with its config directory, `~/.claude-research`.' }],
    windows: [five(55, null), week(48, null)] });
  add('field', 'claude-code', 'Field notes', 'Claude Code, ~/.claude-field', { email: 'field@example.com', plan: 'Pro', state: 'unavailable', readMinAgo: null,
    errors: [{ code: 'claude_awaiting_snapshot', message: 'Its limits show once Subset’s collector runs in Claude Code.' }] },
  { collector: collector('not-installed'), collectCommand: 'example-collector' });
  add('cursor', 'cursor-local', 'Personal', 'Cursor app', { email: 'avery@example.com', plan: 'Ultra',
    windows: [['Total usage', 64], ['Auto + Composer', 41], ['API usage', 78]].map(([label, used]) => month30(label, used, 300, label)),
    measures: [spend(12.1, { periodStart: iso(midnight - 14 * DAY), periodEnd: iso(midnight + 16 * DAY) })] });
  add('anti', 'antigravity', 'Personal', 'Antigravity CLI', { email: 'avery@example.com', windows: [five(21, 3.4, 'gemini-5h'), week(40, 74, 'gemini-week'),
    five(12, 3.4, '3p-5h'), week(67, 74, '3p-week')] }, { collector: collector('installed', clock(13, 52)) });
  add('factory', 'factory-droid', 'Studio', 'Usage API', { plan: 'Pro', windows: [five(15, 4.4), week(31, 120), month30('Monthly', 44, 410),
    five(3, 4.4, 'core_hour'), week(9, 120, 'core_week'), month30('Monthly', 12, 410, 'core_month')], measures: [credit('Extra credit', 25)] }, key('FACTORY_STUDIO_KEY'));
  add('amp', 'amp', 'Personal', 'amp CLI', { measures: [credit('Balance', 7.8)] });
  add('devin', 'devin', 'Studio', 'Usage API', { plan: 'Team', windows: [five(0, 4.8), week(6, 150)] }, key('DEVIN_STUDIO_KEY'));
  add('go', 'opencode', 'Personal', 'Usage API', { plan: 'Go', windows: [five(18, 2.9), week(52, 66), month30('Monthly', 71, 310)] }, key('OPENCODE_GO_KEY'));

  add('older', 'depot', 'Studio', 'Usage API', failed('unavailable', 'provider_down', { plan: 'Yearly contract', readMinAgo: 385, nextReadAt: clock(14, 45),
    measures: [credit('Contract credits', 310), spend(166.3, { note: 'estimate', asOf: clock(7) }), { ...plan('Yearly contract', 310, 500, 'USD', null), endsOn: date(now + 74 * DAY) }] }), key('DEPOT_STUDIO_TOKEN', 'org'));
  add('no-bill', 'depot', 'Northwind', 'Usage API', { state: 'partial', measures: [spend(39.5, { note: 'estimate' })],
    missing: [{ measure: 'credit', reason: 'unknown', note: 'Depot left credits out of its answer.' }] }, key('DEPOT_NORTHWIND_TOKEN', 'org'));
  add('boat', 'boat', 'Personal', 'Usage API', { plan: 'Starter', state: 'blocked', measures: [credit('Wallet', -3.1), spend(79.2, { note: 'machine time at list price' }),
    plan('Machine hours', 0, 100, 'hours')] }, key('BOAT_API_KEY'));
  add('insta', 'instabox', 'Studio', 'Usage API', { plan: 'Team', measures: [credit('Credits', 60, { expiresAt: at(12 * 24), expiryCovers: 'earliest' }),
    spend(54.9, { asOf: clock(13) }), cap('Spend cap', null, null, 'stops', { remaining: 38.4, resetsAt: null }), plan('Included usage', 12, 50)] }, key('INSTABOX_STUDIO_KEY'));
  add('lab', 'instabox', 'Lab', 'Usage API', { plan: 'Free', measures: [credit('Credits', 4.2), spend(6.2, { asOf: clock(13) }), plan('Included usage', 5, 10)],
    missing: [{ measure: 'budget', reason: 'no_figure', note: 'no limit set' }] }, key('INSTABOX_LAB_KEY'));
  add('refused', 'vercel', 'Personal', 'Usage API', failed('unauthorized', 'key_rejected', { readMinAgo: 2990, nextReadAt: clock(18),
    measures: [spend(7.7, { note: `through ${date(now - 3 * DAY)} Los Angeles time`, ...pacific })] }), key('VERCEL_TOKEN', 'team', { scope: 'team_personal', late: 3 }));
  add('hosting', 'vercel', 'Studio', 'Usage API', { measures: [spend(184.6, { note: `through ${date(now - DAY)} Los Angeles time`, ...pacific })] },
    key('VERCEL_STUDIO_TOKEN', 'team', { scope: 'team_studio', late: 1 }));
  add('currency', 'vercel', 'Northwind', 'Usage API', { state: 'partial', missing: [{ measure: 'spend', reason: 'other_currency' }] },
    key('VERCEL_NORTHWIND_TOKEN', 'team', { scope: 'team_northwind' }));
  const unit = ['credit', 'spend', 'budget'].map((measure) => ({ measure, reason: 'unknown', note: 'Railway doesn’t say which unit this is in.' }));
  add('rail', 'railway', 'Personal', 'Usage API', { plan: 'Hobby', state: 'partial', missing: unit }, key('RAILWAY_API_TOKEN', 'workspace', { scope: 'personal' }));
  add('rail-team', 'railway', 'Studio', 'Usage API', { plan: 'Pro', state: 'blocked', missing: unit }, key('RAILWAY_STUDIO_TOKEN', 'workspace', { scope: 'studio' }));
  add('rail-refused', 'railway', 'Northwind', 'Usage API', failed('unauthorized', 'key_rejected', { readMinAgo: null, nextReadAt: clock(9, 10, 1) }),
    key('RAILWAY_NORTHWIND_TOKEN', 'workspace', { scope: 'northwind' }));
  add('ocean', 'digitalocean', 'Studio', 'Usage API', { measures: [credit('Trial credit', 142, { expiresAt: at(9 * 24), expiryCovers: 'earliest' }), credit('Prepaid', 20), credit('Promo', 5),
    spend(28.8, { periodStart: null, periodEnd: null }), cap('Billing alert', 28.8, 40, 'message')] }, key('DIGITALOCEAN_TOKEN', 'token'));

  const free = (used) => [q('Free requests a day', used, 9.7, 'free', null)];
  const toYesterday = { basis: 'calculated', periodEnd: iso(midnight) }, balance = (amount) => credit('Balance', amount, { basis: 'calculated' });
  add('router', 'openrouter', 'Personal', 'Usage API', { pinned: true, windows: free(30), measures: [balance(9.6), spend(88.1, toYesterday), cap('Key limit', null, 150, 'stops', { resetsAt: null })] },
    key('OPENROUTER_API_KEY', 'key', { late: 1 }));
  add('router-team', 'openrouter', 'Studio', 'Usage API', { state: 'partial', windows: free(0), measures: [balance(240), cap('Workspace budget', 182, 200), cap('Key limit', 110.4, 250)],
    missing: [{ measure: 'spend', reason: 'no_permission' }] }, key('OPENROUTER_STUDIO_KEY', 'key', { late: 1 }));
  add('copy', 'openrouter', 'Personal copy', 'Usage API', { sameAs: 'router', windows: free(30), measures: [balance(9.6), spend(88.1, toYesterday)], missing: none },
    key('OPENROUTER_LAB_KEY', 'key', { late: 1 }));
  add('gateway', 'vercel-ai-gateway', 'Studio', 'Usage API', { windows: [q('Token pass', 46, 300, 'pass', null)], measures: [credit('Credits', 41.2), cap('Team budget', 88, 100)] },
    key('AI_GATEWAY_STUDIO_KEY', 'gateway'));
  add('gateway-lab', 'vercel-ai-gateway', 'Lab', 'Usage API', { state: 'partial', nextReadAt: clock(14, 31), measures: [credit('Credits', 5)],
    missing: [{ measure: 'quota', reason: 'failed' }, { measure: 'budget', reason: 'needs_second_key' }] }, key('AI_GATEWAY_LAB_KEY', 'gateway'));
  add('waiting', 'xai', 'Studio', 'Usage API', failed('unavailable', 'rate_limited', { readMinAgo: 26, nextReadAt: clock(14, 50),
    measures: [credit('Prepaid credit', 63.5), spend(48.2), cap('Postpaid limit', 48.2, 150)] }), key('XAI_MANAGEMENT_KEY', 'management', { scope: 'studio' }));
  add('missing', 'xai', 'Research', 'Usage API', failed('unauthorized', 'missing_key', { readMinAgo: null }), key('XAI_RESEARCH_KEY', 'management', { scope: 'research' }));
  add('gamma', 'gamma', 'Studio', 'Usage API', { plan: 'Ultra', measures: [credit('Credits', 4120, { unit: 'credits' })] }, key('GAMMA_API_KEY'));
  add('gamma-lab', 'gamma', 'Lab', 'Usage API', { plan: 'Pro', state: 'partial', missing: [{ measure: 'credit', reason: 'unknown', note: 'Gamma left the balance out of its answer.' }] }, key('GAMMA_LAB_KEY'));
  add('manus', 'manus', 'Personal', 'Usage API', { plan: 'Plus', measures: [credit('Monthly credits', 940, { unit: 'credits' }), credit('Daily credits', 300, { unit: 'credits' }),
    plan('Plan allowance', null, 4000, 'credits')] }, key('MANUS_API_KEY'));
  add('manus-team', 'manus', 'Studio', 'Usage API', { plan: 'Pro', measures: [credit('Monthly credits', 17800, { unit: 'credits' }),
    plan('Plan allowance', null, 19900, 'credits', iso(Date.UTC(year, month + 1, 8)))] }, key('MANUS_STUDIO_KEY'));
  if (many) for (const [label, name, hour, seven] of [['Client one', 'Max 5x', 22, 41], ['Client two', 'Max 5x', 64, 79], ['Client three', 'Pro', 9, 18],
    ['Design', 'Team', 48, 93], ['Writing', 'Pro', 71, 55], ['Night runs', 'Max 20x', 83, 62], ['Spare', 'Pro', 0, 3]]) {
    add(label.toLowerCase().replace(' ', '-'), 'claude-code', label, `Claude Code, ~/.claude-${label.toLowerCase().replace(' ', '-')}`,
      { plan: name, windows: [five(hour, 2.6), week(seven, 70)], measures: [spend(0)], missing: none });
  }
  for (let index = 0; index < omitted; index++) accounts.push({ ...accounts[0] });
  return { status: { schemaVersion: 1, viewId: 'subset.usage.dashboard@1', generatedAt: at(-2 / 60), accounts },
    history, measures, profiles: { profiles }, variables, preferences: { localCredentials: true, localCredentialsChosen: true },
    logins: { pi: [], omp: [{ kind: 'claude', entryId: 'example', email: 'field@example.com' }], opencode: [{ kind: 'chatgpt', email: 'side@example.com' }], hermes: [] } };
}
