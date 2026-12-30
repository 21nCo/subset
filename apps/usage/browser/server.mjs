import { once } from 'node:events';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { credentialEnvAllowed } from '@subset.dev/usage-core';
import { cleanLabel, measuresOf } from '@subset.dev/usage-core/measures';
import { catalog } from '@subset.dev/usage-core/providers/catalog';
import { createSession } from '../../../packages/usage-cli/src/session.mjs';
import { dashboardAccounts } from '../../../packages/usage/test/fixtures/dashboard-accounts.mjs';
import { signedOffAccounts } from '../../../packages/usage/test/fixtures/signed-off-accounts.mjs';

const sets = ['everyday', 'states', 'many', 'first-run', 'loading', 'offline', 'limits', 'legacy-limit', 'hide-three', 'hide-all-shot', 'hidden-agent-shot'];
const excludedPorts = [4174, 5273, 5274, 7377, 7460, 7461, 7462, 7463];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2' };
const emptyHistory = () => ({ schemaVersion: 1, series: {} });
const ident = /^[\w-]{1,64}$/;
const options = {
  openrouter: { key: ['OPENROUTER_PREVIEW_KEY', 'OPENROUTER_REFUSED_KEY', 'OPENROUTER_WAIT_KEY'] },
  'vercel-ai-gateway': { gateway: ['AI_GATEWAY_PREVIEW_KEY'], team: ['VERCEL_PREVIEW_TOKEN', 'VERCEL_REFUSED_TOKEN'] },
  depot: { org: ['DEPOT_PREVIEW_TOKEN', 'DEPOT_OTHER_PLAN_TOKEN'] },
  xai: { management: ['XAI_PREVIEW_KEY'] },
};

function dataFor(set, now, signedOff) {
  const data = signedOff ? signedOffAccounts(now, { many: set === 'many' })
    : dashboardAccounts(now, { many: set === 'many', future: ['states', 'limits'].includes(set), omitted: set === 'states' ? 2 : 0 });
  const accounts = data.status.accounts;
  for (const item of [...accounts, ...data.profiles.profiles]) if (item.id === 'hidden') item.label = 'Unlisted workspace';
  if (['everyday', 'offline'].includes(set) && !signedOff) {
    const diagnostics = new Set(['no_permission', 'wrong_scope', 'plan_required', 'provider_down', 'timeout', 'bad_answer']);
    data.status.accounts = accounts.filter(({ id }) => !diagnostics.has(id));
    data.profiles.profiles = data.profiles.profiles.filter(({ id }) => !diagnostics.has(id));
  }
  for (const [provider, fields] of Object.entries(options)) {
    for (const [slot, names] of Object.entries(fields)) (data.variables[provider][slot] ??= []).push(...names);
  }
  if (set === 'hide-all-shot' || set === 'hidden-agent-shot') {
    const hide = set === 'hide-all-shot'
      ? new Set(data.profiles.profiles.map(({ id }) => id).filter((id) => id !== 'manus-team'))
      : new Set(accounts.filter(({ provider, label }) => ['digitalocean', 'openrouter'].includes(provider) && label === 'Studio').map(({ id }) => id));
    for (const account of [...accounts, ...data.profiles.profiles]) if (hide.has(account.id)) account.hidden = true;
  }
  if (set === 'hide-three') {
    const three = new Set(['router', 'copy', 'field']);
    data.status.accounts = accounts.filter(({ id }) => three.has(id));
    data.profiles.profiles = data.profiles.profiles.filter(({ id }) => three.has(id));
  }
  if (set === 'first-run') {
    data.status.accounts = [];
    data.profiles.profiles = [];
    data.preferences = { localCredentials: false, localCredentialsChosen: false };
    data.history = emptyHistory();
    data.measures = emptyHistory();
  }
  if (['limits', 'legacy-limit'].includes(set)) {
    const legacy = set === 'legacy-limit';
    const sample = accounts.find(({ id }) => id === (legacy ? 'managed' : 'gamma'));
    const existing = data.profiles.profiles.find(({ id }) => id === sample.id);
    if (legacy) {
      data.status.accounts = accounts.filter(({ provider }) => catalog[provider]?.signIn === 'env-key');
      data.profiles.profiles = data.profiles.profiles.filter(({ provider }) => catalog[provider]?.signIn === 'env-key');
    }
    for (let index = 1; (legacy ? index <= 20 : data.profiles.profiles.length < 50); index++) {
      const id = `limit-${index}`, label = `Example account ${index}`;
      data.status.accounts.push({ ...sample, id, label });
      data.profiles.profiles.push({ ...existing, id, label, ...(legacy ? {} : { credentials: { key: `GAMMA_EXAMPLE_${index}_KEY` } }) });
    }
    if (!legacy) data.status.accounts.push({ ...sample, id: 'outside-limit', label: 'Account over the display limit' });
  }
  return data;
}

async function bodyOf(request) {
  let text = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 8192) throw new Error('Request too large.');
  }
  const body = JSON.parse(text);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request.');
  return body;
}

function fail(kind, state, gives = []) {
  return { state, errors: [{ code: kind, kind, message: 'Could not read usage.' }], gives };
}

function sourceKey(profile) {
  const { id, credentials, scopeField } = catalog[profile.provider];
  return JSON.stringify([id, credentials.map(({ slot }) => profile.credentials?.[slot]),
    profile.scope ?? scopeField?.whenEmpty, profile.claudeConfigDir, profile.factoryHome, profile.login, profile.entryId]);
}

// The harness plays the host side of MCP Apps over postMessage, including an opaque iframe origin.
function agentPage(theme, data, storage) {
  const status = { structuredContent: data.status };
  const history = { structuredContent: { ...data.history, ...(Object.keys(data.measures.series).length ? { measures: data.measures.series } : {}) } };
  const encoded = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Usage in a chat</title>
<style>html { color-scheme: ${theme}; } body { margin: 0; } iframe { display: block; border: 0; width: 100%; height: 100vh; }</style>
<iframe title="Usage in a chat" sandbox="allow-scripts${storage ? ' allow-same-origin' : ''}"></iframe>
<script>
const frame = document.querySelector('iframe');
const usageStatus = ${encoded(status)};
const quotaHistory = ${encoded(history)};
window.fixtureTools = [];
const frameOrigin = ${storage ? 'location.origin' : "'null'"};
const send = (message) => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, frameOrigin === 'null' ? '*' : frameOrigin);
window.addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || event.origin !== frameOrigin || event.data?.jsonrpc !== '2.0') return;
  const { id, method, params } = event.data;
  if (method === 'ui/notifications/initialized') {
    send({ method: 'ui/notifications/tool-input', params: { arguments: {} } });
    send({ method: 'ui/notifications/tool-result', params: usageStatus });
  } else if (method === 'ui/initialize') {
    send({ id, result: { protocolVersion: '2026-01-26', hostContext: { theme: ${encoded(theme)} }, hostInfo: { name: 'Fixture chat', version: '1' }, hostCapabilities: {} } });
  } else if (method === 'tools/call') {
    if (params?.name === 'usage_status' || params?.name === 'usage_history') {
      window.fixtureTools.push(params.name);
      send({ id, result: params.name === 'usage_status' ? usageStatus : quotaHistory });
    } else send({ id, error: { code: -32601, message: 'Tool is not available.' } });
  } else if (method === 'ui/notifications/size-changed' && Number.isFinite(params?.height)) {
    frame.style.height = Math.max(innerHeight, Math.min(20000, Math.ceil(params.height))) + 'px';
  }
});
frame.src = '/mcp-app/dashboard.html';
</script></html>`;
}

/** `signedOff` serves the accounts of the signed-off pictures in place of the ones the checks use. */
export async function startServer({ set = 'everyday', port = 0, now = Date.now(), signIn = 'waiting', signedOff = false } = {}) {
  if (!sets.includes(set) || !['waiting', 'failed', 'works'].includes(signIn)) throw new Error('Unknown fixture set or sign-in outcome.');
  if (!Number.isInteger(port) || port < 0 || port > 65535 || excludedPorts.includes(port)) throw new Error('Choose a fixture port.');
  const dist = await realpath(fileURLToPath(new URL('../dist/', import.meta.url)));
  const data = dataFor(set, now, signedOff);
  const profiles = data.profiles.profiles;
  const history = [data.history, data.measures];
  const session = createSession(() => `subset_usage_fixture_${server.address().port}`);
  const checks = new Map(), resets = new Map();
  const loading = Promise.withResolvers();
  if (set !== 'loading') loading.resolve();
  let origin, count = 0, reads = 0, offline = false, connection = null, connectionLabel = '', poll = 0;
  let outcome = signIn;
  const requests = [];

  function candidate(body) {
    const { provider, credentials, scope, label, claudeConfigDir, factoryHome, login, entryId } = body;
    if (!Object.hasOwn(catalog, provider)) return null;
    const { credentials: fields, scopeField } = catalog[provider];
    if (credentials !== undefined && (!credentials || typeof credentials !== 'object' || Array.isArray(credentials))) return null;
    if (fields.some(({ required, slot }) => required && !Object.hasOwn(credentials ?? {}, slot))) return null;
    if (Object.entries(credentials ?? {}).some(([slot, name]) => !credentialEnvAllowed(provider, name, slot))) return null;
    if (scope === undefined ? scopeField?.required : typeof scope !== 'string' || !scopeField ||
      /[/\\?#\p{Cc}]/u.test(scope) || ['.', '..'].includes(scope) || !new RegExp(scopeField.pattern).test(scope)) return null;
    return { provider, label: cleanLabel(typeof label === 'string' ? label : '') ?? '', managed: false, current: false,
      ...(credentials && { credentials }), ...(scope !== undefined && { scope }),
      ...Object.fromEntries(Object.entries({ claudeConfigDir, factoryHome, login, entryId }).filter(([, value]) => typeof value === 'string')) };
  }

  function template(provider) {
    return data.status.accounts.find((account) => account.provider === provider && account.state === 'ok' && !account.hidden)
      ?? dashboardAccounts(now).status.accounts.find((account) => account.provider === provider && account.state === 'ok' && !account.hidden);
  }

  function check(profile) {
    const names = Object.entries(profile.credentials ?? {});
    if (names.some(([slot, name]) => !data.variables[profile.provider]?.[slot]?.includes(name))) return fail('missing_key', 'unauthorized');
    if (profile.scope && /^(team_)?wrong$/.test(profile.scope)) return fail('wrong_scope', 'unavailable');
    if (names.some(([, name]) => name.includes('_OTHER_PLAN_'))) return fail('plan_required', 'unsupported');
    if (names.some(([, name]) => name.includes('_WAIT_'))) return fail('rate_limited', 'unavailable');
    const sample = template(profile.provider);
    const gives = new Set(sample?.windows.length ? ['quota'] : []);
    for (const measure of sample ? measuresOf(sample) : []) gives.add(measure.type);
    if (names.some(([slot, name]) => slot !== 'team' && name.includes('_REFUSED_'))) return fail('key_rejected', 'unauthorized');
    if (profile.provider === 'vercel-ai-gateway' && (!profile.credentials?.team || !profile.scope)) gives.delete('budget');
    if (profile.provider === 'vercel-ai-gateway' && profile.credentials?.team?.includes('_REFUSED_')) {
      gives.delete('budget');
      return fail('key_rejected', 'partial', [...gives]);
    }
    return { state: 'ok', errors: [], gives: [...gives] };
  }

  function add(profile) {
    const keyBased = catalog[profile.provider].signIn === 'env-key';
    if (!keyBased && profiles.filter(({ provider }) => catalog[provider].signIn !== 'env-key').length >= 20)
      return { error: 'The dashboard already has 20 accounts.' };
    if (profiles.length >= 50) return { error: 'The dashboard already has 50 accounts.' };
    if (profiles.some((existing) => sourceKey(existing) === sourceKey(profile))) return { error: 'This account is already connected.' };
    const id = `fixture-${++count}`;
    const sample = template(profile.provider);
    const { state, errors, gives } = check(profile);
    const account = { id, provider: profile.provider, label: profile.label || catalog[profile.provider].name,
      plan: sample?.plan ?? null, source: keyBased ? 'Usage API' : 'CLI sign-in', state,
      observedAt: ['ok', 'partial'].includes(state) ? new Date(now).toISOString() : null,
      windows: gives.includes('quota') ? sample?.windows ?? [] : [], resetCredits: null, errors,
      measures: (sample ? measuresOf(sample) : []).filter(({ type }) => gives.includes(type)) };
    if (profile.provider === 'vercel-ai-gateway' && !gives.includes('budget')) {
      account.missing = [{ measure: 'budget', reason: state === 'partial' ? 'failed' : profile.credentials?.team ? 'needs_scope' : 'needs_second_key' }];
    }
    if (errors[0]?.kind === 'rate_limited') account.nextReadAt = new Date(now + 300_000).toISOString();
    profiles.push({ ...profile, id });
    data.status.accounts.push(account);
    return { id };
  }

  async function api(request, response, path) {
    const send = (value, code = 200) => response.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const error = (message, code = 400) => send({ error: message }, code);
    const method = request.method;
    const route = `${method} ${path}`;
    if (request.headers['x-subset-request'] !== '1' || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site']) ||
        (method !== 'GET' && request.headers.origin !== origin)) return error('Invalid dashboard request.', 403);
    requests.push(route);
    if (route === 'POST /api/session') {
      const opened = session.exchange((await bodyOf(request)).nonce);
      if (!opened) return error('This link was already used.', 401);
      response.setHeader('Set-Cookie', opened.cookie);
      return send({ session: opened.key });
    }
    if (!session.accepts(request.headers.cookie, request.headers['x-subset-session'])) return send({ error: 'The dashboard has no session.', command: 'subset-usage' }, 401);
    switch (route) {
      case 'GET /api/status':
        await loading.promise;
        return offline || (set === 'offline' && reads++ > 0) ? error('Could not refresh usage.', 503) : send(data.status);
      case 'GET /api/profiles': return send(data.profiles);
      case 'GET /api/history': return send(data.history);
      case 'GET /api/measure-history': return send(data.measures);
      case 'GET /api/preferences': return send(data.preferences);
      case 'GET /api/variables': return send(data.variables);
      case 'GET /api/stored-logins': return send(data.preferences.localCredentials ? data.logins :
        Object.fromEntries(Object.keys(data.logins).map((name) => [name, []])));
      case 'PUT /api/preferences': {
        const { localCredentials } = await bodyOf(request);
        if (typeof localCredentials !== 'boolean') return error('Invalid usage preferences.');
        data.preferences = { localCredentials, localCredentialsChosen: true };
        return send(data.preferences);
      }
      case 'DELETE /api/history':
        for (const item of history) item.series = {};
        return send({ cleared: true });
      case 'POST /api/profiles/check':
      case 'POST /api/profiles': {
        const profile = candidate(await bodyOf(request));
        if (!profile) return error('Invalid usage account configuration.');
        if (path.endsWith('/check')) {
          if (!profile.credentials) return error('Invalid usage account configuration.');
          const key = sourceKey(profile);
          const previous = checks.get(key);
          if (previous && Date.now() < previous.until) return send(previous.result);
          const result = check(profile);
          checks.set(key, { result, until: Date.now() + 60_000 });
          return send(result);
        }
        const added = add(profile);
        return send(added, added.error ? 400 : 201);
      }
      case 'POST /api/profiles/current':
      case 'POST /api/profiles/claude-default': {
        const claude = path.endsWith('claude-default');
        const existing = profiles.find((item) => claude ? item.defaultClaude : item.current);
        if (existing) return send({ id: existing.id }, 201);
        const added = add({ provider: claude ? 'claude-code' : 'codex-chatgpt', label: 'Personal',
          current: !claude, ...(claude && { defaultClaude: true }), managed: false });
        return send(added, added.error ? 400 : 201);
      }
      case 'POST /api/connections': {
        if (connection && ['pending', 'validating'].includes(connection.state)) return error('A sign-in is already active.');
        const { label } = await bodyOf(request);
        connectionLabel = cleanLabel(typeof label === 'string' ? label : '') || 'Browser example';
        connection = { id: `login-${++count}`, state: 'pending', authUrl: null };
        poll = 0;
        return send(connection, 201);
      }
      case 'GET /api/connections/active':
        return send({ connection: ['pending', 'validating'].includes(connection?.state) ? connection : null });
    }
    const [, area, id, action, extra] = path.slice('/api'.length).split('/');
    if (extra !== undefined || !ident.test(id ?? '')) return error('Unknown fixture request.', 404);
    if (area === 'connections' && connection?.id === id) {
      if (method === 'POST' && action === 'cancel') {
        connection.state = 'cancelled';
        return send(connection);
      }
      if (method === 'GET' && !action) {
        if (outcome !== 'waiting' && ['pending', 'validating'].includes(connection.state) && ++poll >= 2) {
          const added = outcome === 'works' ? add({ provider: 'codex-chatgpt', label: connectionLabel, managed: true, current: false, entryId: id }) : null;
          if (added?.id) connection.state = 'connected';
          else Object.assign(connection, { state: 'error', error: added?.error ?? 'ChatGPT sign-in did not complete. Try again.' });
        } else if (outcome !== 'waiting' && connection.state === 'pending') connection.state = 'validating';
        return send(connection);
      }
    }
    if (area !== 'profiles') return error('Unknown fixture request.', 404);
    const profile = profiles.find((item) => item.id === id);
    if (!profile) return error('Account was not found.', 404);
    const copies = data.status.accounts.filter((account) => account.id === id);
    if (method === 'PATCH' && !action) {
      const change = await bodyOf(request);
      if (!Object.keys(change).length || Object.keys(change).some((key) => !['label', 'hidden', 'pinned'].includes(key)) ||
        ('label' in change && typeof change.label !== 'string') ||
        ['hidden', 'pinned'].some((mark) => mark in change && typeof change[mark] !== 'boolean')) return error('Invalid account changes.');
      for (const item of [profile, ...copies]) {
        if ('label' in change) item.label = cleanLabel(change.label) ?? '';
        for (const mark of ['hidden', 'pinned']) if (mark in change) {
          if (change[mark]) item[mark] = true;
          else delete item[mark];
        }
      }
      return send(profile);
    }
    if (method === 'DELETE' && !action) {
      if ((await bodyOf(request)).confirmation !== id) return error('Invalid account ID.');
      profiles.splice(profiles.indexOf(profile), 1);
      data.status.accounts = data.status.accounts.filter((item) => item.id !== id);
      const copies = data.status.accounts.filter((account) => account.sameAs === id);
      if (copies.length) {
        delete copies[0].sameAs;
        for (const account of copies.slice(1)) account.sameAs = copies[0].id;
      }
      for (const item of history) delete item.series[id];
      return send(profile);
    }
    if (action === 'collector' && ['POST', 'DELETE'].includes(method) && ['claude-code', 'antigravity'].includes(profile.provider)) {
      profile.collector = { ...profile.collector, state: method === 'POST' ? 'installed' : 'not-installed',
        settingsFile: '~/example/settings.json', chained: false, lastRun: null };
      return send(profile.collector);
    }
    if (action === 'reset' && method === 'POST' && profile.provider === 'codex-chatgpt') {
      const { idempotencyKey } = await bodyOf(request);
      if (typeof idempotencyKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(idempotencyKey)) return error('Invalid reset request.');
      const key = `${id}:${idempotencyKey}`;
      if (resets.has(key)) return send(resets.get(key));
      const credits = copies[0]?.resetCredits?.credits.slice().sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)).slice(1);
      if (!copies[0]?.resetCredits?.availableCount) return send({ outcome: 'noCredit' });
      for (const account of copies) {
        account.resetCredits = credits.length ? { availableCount: credits.length, earliestExpiry: credits[0].expiresAt, credits } : null;
        account.windows = account.windows.map((window) => ({ ...window, usedPercent: 0, remainingPercent: 100 }));
      }
      const result = { outcome: 'reset' };
      resets.set(key, result);
      return send(result);
    }
    return error('Unknown fixture request.', 404);
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.headers.host !== new URL(origin).host || (request.headers.origin && request.headers.origin !== origin)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const { pathname, searchParams } = new URL(request.url, origin);
      if (pathname.startsWith('/api/')) return await api(request, response, pathname);
      if (request.method !== 'GET') return response.writeHead(405).end();
      if (pathname === '/open') return response.writeHead(302, { Location: `/#session=${session.nonce()}` }).end();
      if (pathname === '/agent') return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(agentPage(searchParams.get('theme') === 'dark' ? 'dark' : 'light', data, searchParams.get('storage') === '1'));
      const file = await realpath(resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname)));
      if (!file.startsWith(dist + sep)) return response.writeHead(404).end();
      const content = await readFile(file);
      return response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' }).end(content);
    } catch {
      if (request.url?.startsWith('/api/')) return response.writeHead(400, { 'Content-Type': 'application/json' })
        .end('{"error":"Invalid fixture request."}');
      return response.writeHead(404).end();
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin, openingUrl: () => `${origin}/#session=${session.nonce()}`, requests,
    snapshot: () => structuredClone(data), finishLoading: () => loading.resolve(),
    setOffline: (value) => { offline = value; }, setSignIn: (value) => { outcome = value; },
    close: () => new Promise((done, reject) => {
      loading.resolve();
      server.close((error) => error ? reject(error) : done());
      server.closeAllConnections();
    }),
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [name, port, signIn] = process.argv.slice(2);
  const signedOff = name === 'signed-off';
  const server = await startServer({ set: signedOff ? undefined : name, signedOff, port: port === undefined ? 0 : Number(port), signIn });
  console.log(`${server.origin}/open\n${server.origin}/agent?theme=light\n${server.origin}/agent?theme=dark`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void server.close());
}
