import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DAEMON_VERSION, isOlderVersion } from '../../src/daemon/index.mjs';

test('versions compare in semver order; a missing one is older and an unreadable one is not', () => {
  const ascending = ['0.0.9', '0.1.0-beta.2', '0.1.0-beta.10', '0.1.0-beta.x', '0.1.0-beta.x.1', '0.1.0', '0.1.1', '0.2.0', '0.10.0', '1.0.0'];
  for (const [index, version] of ascending.entries()) {
    for (const [other, current] of ascending.entries()) assert.equal(isOlderVersion(version, current), index < other, `${version} against ${current}`);
  }
  assert.equal(isOlderVersion('0.1.0+build.1', '0.1.0'), false);
  for (const missing of [undefined, null]) assert.equal(isOlderVersion(missing, '0.1.0'), true);
  for (const unreadable of ['', '0.1', 'v0.0.1', 'old', 1, {}]) assert.equal(isOlderVersion(unreadable, '0.1.0'), false, String(unreadable));
});

test('the macOS app names the version of the CLI it embeds', () => {
  const models = readFileSync(new URL('../../../../native/timer/Core/Models.swift', import.meta.url), 'utf8');
  // A beta build adds its prerelease part to the package version alone.
  assert.equal(/^public let bundledDaemonVersion = "([^"]+)"$/m.exec(models)?.[1], DAEMON_VERSION.split('-')[0]);
});
