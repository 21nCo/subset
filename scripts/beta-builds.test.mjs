import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { betaOptOuts, currentBeta, marketingVersion, nextBuildNumber, optedOut, planTarget } from './beta-builds.mjs';
import { betaVerdict, isNewerBeta, packageNamePattern } from './npm-beta-guard.mjs';

test('reads the one MARKETING_VERSION of a project', () => {
  assert.equal(marketingVersion('MARKETING_VERSION = 0.1.1;\n\t\tMARKETING_VERSION = 0.1.1;'), '0.1.1');
  assert.equal(marketingVersion('MARKETING_VERSION = "1.0.0";'), '1.0.0');
  assert.throws(() => marketingVersion('CURRENT_PROJECT_VERSION = 1;'), /found none/);
  assert.throws(() => marketingVersion('MARKETING_VERSION = 1.0.0; MARKETING_VERSION = 1.1.0;'), /found 1\.0\.0, 1\.1\.0/);
  assert.throws(() => marketingVersion('MARKETING_VERSION = 1.0;'), /not x\.y\.z/);
});

test('numbers beta builds after every earlier test build of the version', () => {
  const tags = ['macos/breaks/v0.1.0', 'macos/breaks/v0.1.1-dev.1', 'macos/breaks/v0.1.1-dev.2', 'macos/breaks/v0.1.2-beta.9'];
  assert.equal(nextBuildNumber(tags, 'macos/breaks/v', '0.1.1'), 3);
  assert.equal(nextBuildNumber([...tags, 'macos/breaks/v0.1.1-beta.3'], 'macos/breaks/v', '0.1.1'), 4);
  // The highest number counts, not how many tags there are, so a deleted tag's number is never reused.
  assert.equal(nextBuildNumber(['macos/breaks/v0.1.1-dev.1', 'macos/breaks/v0.1.1-beta.4'], 'macos/breaks/v', '0.1.1'), 5);
  assert.equal(nextBuildNumber(tags, 'macos/breaks/v', '0.2.0'), 1);
  // Other apps, look-alike versions, and malformed numbers don't count.
  assert.equal(nextBuildNumber(['macos/breaks-pro/v0.1.1-beta.5', 'macos/breaks/v10.1.1-beta.5', 'macos/breaks/v0.1.1-beta.07'], 'macos/breaks/v', '0.1.1'), 1);
  assert.equal(nextBuildNumber(['usage-v0.1.0', 'usage-v0.2.0-beta.2'], 'usage-v', '0.2.0'), 3);
});

test('plans a beta only for a changed, unreleased version', () => {
  const target = { prefix: 'macos/breaks/v', version: '0.1.1', tags: ['macos/breaks/v0.1.0', 'macos/breaks/v0.1.1-dev.2'] };
  assert.deepEqual(planTarget({ ...target, changed: true }), { tag: 'macos/breaks/v0.1.1-beta.3' });
  assert.deepEqual(planTarget({ ...target, changed: null }), { tag: 'macos/breaks/v0.1.1-beta.3' });
  assert.match(planTarget({ ...target, changed: false }).skip, /unchanged/);
  assert.deepEqual(planTarget({ ...target, changed: false, forced: true }), { tag: 'macos/breaks/v0.1.1-beta.3' });
  assert.match(planTarget({ ...target, version: '0.1.0', changed: true }).skip, /already released/);
  assert.match(planTarget({ ...target, version: '0.1.0', changed: false, forced: true }).skip, /already released/);
});

test('orders beta versions', () => {
  assert.equal(isNewerBeta('0.2.0-beta.2', '0.2.0-beta.1'), true);
  assert.equal(isNewerBeta('0.2.0-beta.10', '0.2.0-beta.9'), true);
  assert.equal(isNewerBeta('0.2.1-beta.1', '0.2.0-beta.7'), true);
  assert.equal(isNewerBeta('0.2.0-beta.1', '0.2.0-beta.2'), false);
  assert.equal(isNewerBeta('0.2.0-beta.1', '0.2.0-beta.1'), false);
  assert.equal(isNewerBeta('0.2.0-beta.1', '0.1.9-next.3'), true);
  assert.equal(isNewerBeta('0.2.0-beta.1', undefined), true);
  assert.throws(() => isNewerBeta('0.2.0', '0.2.0-beta.1'), /not an x\.y\.z-beta\.n/);
});

test('publishes a beta only before its release and never behind a newer beta', () => {
  const packument = { 'dist-tags': { latest: '0.1.0' }, versions: { '0.1.0': {} } };
  assert.deepEqual(betaVerdict(packument, '0.2.0', '0.2.0-beta.1'), { publish: true });
  assert.match(betaVerdict(null, '0.2.0', '0.2.0-beta.1').error, /no live release/);
  assert.match(betaVerdict({ 'dist-tags': {}, versions: {} }, '0.2.0', '0.2.0-beta.1').error, /no live release/);
  assert.match(betaVerdict({ 'dist-tags': { latest: '0.0.0' }, versions: { '0.0.0': {} } }, '0.2.0', '0.2.0-beta.1').error, /no live release/);
  assert.match(betaVerdict(packument, '0.1.0', '0.1.0-beta.1').error, /already released/);
  const ahead = { ...packument, 'dist-tags': { latest: '0.1.0', beta: '0.2.0-beta.2' } };
  assert.equal(betaVerdict(ahead, '0.2.0', '0.2.0-beta.1').publish, false);
  assert.equal(betaVerdict(ahead, '0.2.0', '0.2.0-beta.3').publish, true);
  // A rerun of the beta the channel already points at publishes again (npm then refuses the duplicate version).
  assert.equal(betaVerdict(ahead, '0.2.0', '0.2.0-beta.2').publish, true);
});

test('a named, unchanged target reuses only a published beta of its current version', () => {
  const target = { prefix: 'macos/breaks/v', version: '0.1.1', tags: ['macos/breaks/v0.1.1-beta.3'], forced: true };
  assert.deepEqual(planTarget({ ...target, changed: false, reusable: 'macos/breaks/v0.1.1-beta.3' }),
    { skip: 'unchanged since macos/breaks/v0.1.1-beta.3, which is published', reuse: 'macos/breaks/v0.1.1-beta.3' });
  // Without a published beta to reuse (a failed build, a legacy dev build), a named target is built.
  assert.deepEqual(planTarget({ ...target, changed: false }), { tag: 'macos/breaks/v0.1.1-beta.4' });
  assert.deepEqual(planTarget({ ...target, changed: true, reusable: 'macos/breaks/v0.1.1-beta.3' }), { tag: 'macos/breaks/v0.1.1-beta.4' });
  assert.equal(currentBeta('macos/breaks/v0.1.1-beta.3', 'macos/breaks/v', '0.1.1'), 'macos/breaks/v0.1.1-beta.3');
  assert.equal(currentBeta('macos/breaks/v0.1.1-dev.2', 'macos/breaks/v', '0.1.1'), undefined);
  assert.equal(currentBeta('macos/breaks/v0.1.0-beta.9', 'macos/breaks/v', '0.1.1'), undefined);
  assert.equal(currentBeta(undefined, 'usage-v', '0.2.0'), undefined);
});

// Runs the planner on this checkout. Without --skip-unchanged it reads only git and the repository, never the network.
function plan(...args) {
  const { GITHUB_OUTPUT: _output, ...env } = process.env;
  const script = fileURLToPath(new URL('./beta-builds.mjs', import.meta.url));
  return JSON.parse(execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', env }));
}

test('leaves an opted-out target out of beta builds, and only that one', (t) => {
  assert.equal(optedOut('macos/system'), undefined);
  betaOptOuts.set('macos/example', 'SET-1');
  t.after(() => betaOptOuts.delete('macos/example'));
  assert.equal(optedOut('macos/example'), 'kept out of beta builds until SET-1');
  for (const name of ['macos/system', 'macos/examples', 'example', 'npm/usage']) assert.equal(optedOut(name), undefined);
});

test('plans a beta of System like any other app', () => {
  const system = plan('--only', 'macos/system');
  assert.deepEqual(system.skipped, []);
  assert.deepEqual(system.builds.map((build) => build.name), ['macos/system']);
});

test('an app that brings npm workspaces lists every one whose code it brings, so a change to any of them builds a beta', () => {
  const root = new URL('../', import.meta.url);
  const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
  const workspaces = new Map();
  for (const parent of ['packages', 'apps']) {
    for (const name of readdirSync(new URL(parent, root))) {
      const path = `${parent}/${name}/package.json`;
      if (existsSync(new URL(path, root))) workspaces.set(read(path).name, read(path));
    }
  }
  for (const id of readdirSync(new URL('native', root))) {
    if (!existsSync(new URL(`native/${id}/macos-release.json`, root))) continue;
    const listed = read(`native/${id}/macos-release.json`).workspaces ?? [];
    const needed = new Set(listed);
    for (const name of needed) {
      const { dependencies, devDependencies } = workspaces.get(name);
      for (const other of Object.keys({ ...dependencies, ...devDependencies })) if (workspaces.has(other)) needed.add(other);
    }
    assert.deepEqual([...needed].sort(), [...listed].sort(), id);
  }
});

test('the beta guard accepts the scoped and unscoped names it publishes, and nothing that could leave the registry path', () => {
  for (const name of ['@subset.dev/usage', '@subset.dev/link-capture', 'subset.dev']) assert.ok(packageNamePattern.test(name), name);
  for (const name of ['', '@subset.dev', '@subset.dev/', '../x', 'a/b', '@a/b/c', '-x', '.x', 'Subset', 'a b', '@a/../b']) {
    assert.equal(packageNamePattern.test(name), false, name);
  }
});
