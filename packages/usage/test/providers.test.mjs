import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { USAGE_PROVIDERS, credentialEnvAllowed } from '../dist/index.js';
import { catalog } from '../dist/providers/catalog.js';
import { adapterFor, registry } from '../dist/providers/registry.js';
import { providerLogos } from '../dist/provider-logos.js';
import { providerMeta } from '../dist/present.js';

const root = new URL('../src/providers/', import.meta.url);
const keys = ['openrouter', 'vercel-ai-gateway', 'vercel', 'xai', 'depot', 'boat', 'instabox', 'digitalocean', 'railway', 'gamma', 'manus'];
const intervals = [5, 5, 360, 15, 30, 5, 10, 15, 15, 15, 5];

test('every provider folder has one complete catalog entry, registered reader and mark', async () => {
  const dirs = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual(dirs.sort(), [...USAGE_PROVIDERS].sort());
  assert.deepEqual(Object.keys(catalog), [...USAGE_PROVIDERS]);
  assert.deepEqual(Object.keys(registry), [...USAGE_PROVIDERS]);
  assert.equal(new Set(Object.values(catalog).map((p) => p.id)).size, dirs.length);
  assert.equal(adapterFor('__proto__'), undefined);
  assert.equal(adapterFor('unknown'), undefined);
  for (const id of dirs) {
    const files = await readdir(new URL(id + '/', root));
    for (const name of ['info.ts', 'read.ts']) assert.ok(files.includes(name), id);
    const { info } = await import('../dist/providers/' + id + '/info.js');
    const reader = adapterFor(id);
    assert.equal(info.id, id);
    assert.equal(info, catalog[id]);
    assert.equal(reader.info, info);
    assert.equal((await import('../dist/providers/' + id + '/read.js')).adapter, reader);
    for (const name of ['parseAccount', 'sourceKey', 'read']) assert.equal(typeof reader[name], 'function', id);
    assert.ok(Number.isInteger(reader.minIntervalMs) && reader.minIntervalMs >= 0);
    assert.ok(info.name && info.mark && providerLogos[id].body);
    assert.equal(providerMeta[id].name, info.name);
    assert.ok(['coding', 'sandbox', 'hosting', 'ai', 'saas'].includes(info.category));
    assert.ok(['cli', 'local-login', 'snapshot', 'env-key'].includes(info.signIn));
    assert.deepEqual(Object.keys(info.offers).sort(), ['budget', 'credit', 'entitlement', 'quota', 'spend']);
    assert.ok(Object.values(info.offers).every((v) => ['yes', 'part', 'no'].includes(v)));
    assert.ok(Array.isArray(info.credentials));
    for (const field of info.credentials) {
      assert.ok(field.slot && field.label && field.envWords && field.suggestedEnv);
      assert.equal(typeof field.required, 'boolean');
      assert.ok(credentialEnvAllowed(id, field.suggestedEnv, field.slot));
      assert.equal(credentialEnvAllowed(id, 'GITHUB_TOKEN', field.slot), false);
      if (keys.includes(id)) assert.ok(field.alsoAllows);
    }
    if (info.scopeField) {
      assert.ok(info.scopeField.label && info.scopeField.pattern);
      assert.equal(typeof info.scopeField.required, 'boolean');
    }
    if (keys.includes(id)) {
      assert.equal(info.mark, id);
      assert.equal(info.signIn, 'env-key');
      assert.equal(reader.kind, 'key');
      assert.equal(reader.minIntervalMs, intervals[keys.indexOf(id)] * 60_000);
      assert.ok(files.includes('calls.ts') && reader.calls.length);
      assert.equal(new Set(reader.calls.map((call) => call.id)).size, reader.calls.length);
      for (const call of reader.calls) {
        assert.ok(info.credentials.some((field) => field.slot === call.keySlot));
        assert.match(call.url, /^https:[^?#]+$/);
        assert.equal(call.method === 'POST', typeof call.body === 'string');
        assert.ok(call.auth.header);
      }
    } else assert.equal(reader.kind, 'present');
  }
});

test('catalog runtime imports stay browser-only', async () => {
  const seen = new Set();
  async function visit(file) {
    if (seen.has(file.href)) return;
    seen.add(file.href);
    const js = await readFile(file, 'utf8');
    assert.doesNotMatch(js, /\b(?:require\s*\(|process\.|Buffer\b|import\s*\()/);
    for (const [, path] of js.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      assert.match(path, /^\.\.?\//);
      await visit(new URL(path, file));
    }
  }
  await visit(new URL('../dist/providers/catalog.js', import.meta.url));
  assert.ok(seen.size >= USAGE_PROVIDERS.length + 1);
});

test('key readers use only the declared request helper', async () => {
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  const checked = new Set();
  for (const file of files) {
    if (!file.isFile()) continue;
    const path = file.parentPath + '/' + file.name;
    const [dir] = relative(fileURLToPath(root), path).split(sep);
    if (keys.includes(dir)) checked.add(dir);
    else if (file.name !== 'vercel-shared.ts') continue;
    assert.doesNotMatch(await readFile(path, 'utf8'), /\bfetch\s*\(|fetchJson|node:(?:https?|child_process)|process\s*\.\s*env/, path);
  }
  assert.deepEqual(checked, new Set(keys));
});

test('variable words are bounded and belong to the selected key slot', () => {
  const id = 'vercel-ai-gateway';
  assert.equal(credentialEnvAllowed(id, 'VERCEL_TOKEN'), false);
  assert.equal(credentialEnvAllowed(id, 'VERCEL_TOKEN', 'gateway'), false);
  assert.equal(credentialEnvAllowed(id, 'AI_GATEWAY_API_KEY', 'gateway'), true);
  assert.equal(credentialEnvAllowed(id, 'AI_GATEWAY_API_KEY', 'team'), false);
  assert.equal(credentialEnvAllowed(id, 'VERCEL_TOKEN', 'team'), true);
  assert.equal(credentialEnvAllowed(id, 'OTHER_AI_GATEWAY2'), false);
  assert.equal(credentialEnvAllowed('openrouter', 'WORK_OPENROUTER_KEY'), true);
  assert.equal(credentialEnvAllowed('openrouter', 'WORK_OPENROUTER_KEY', 'other'), false);
});
