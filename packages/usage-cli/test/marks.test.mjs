import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAccounts } from '../src/accounts.mjs';

for (const [name, profile] of [
  ['codex-profiles.json', { provider: 'amp', managed: false, credentialEnv: 'AMP_TEST' }],
  ['usage-accounts.json', { provider: 'openrouter', credentials: { key: 'OPENROUTER_TEST' } }],
]) {
  test(name + ' preserves absent marks and supports setting, renaming, clearing and removing', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'subset-marks-'));
    const file = join(root, name);
    const accounts = createAccounts({ profilesFile: join(root, 'codex-profiles.json'), snapshotRoot: join(root, 'snapshot') });
    t.after(async () => { await accounts.close(); await rm(root, { recursive: true, force: true }); });
    const wrap = (rows) => profile.credentials ? { schemaVersion: 1, accounts: rows } : rows;
    const original = { id: 'first', label: 'Work', ...profile };
    const bytes = JSON.stringify(wrap([original]), null, 2) + '\n';
    await writeFile(file, bytes);
    const read = async () => JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(await accounts.profiles(), [original]);
    await accounts.list();
    assert.equal(await readFile(file, 'utf8'), bytes);
    for (const changes of [{ hidden: 'true' }, { hidden: null }, { pinned: 1 }, { pinned: {} },
      { pinned: true, other: false }, { default: true }, { label: 1 }, []]) {
      await assert.rejects(accounts.patchProfile('first', changes));
    }
    assert.equal(await readFile(file, 'utf8'), bytes);
    await accounts.patchProfile('first', { pinned: true });
    await accounts.patchProfile('first', { hidden: true });
    const both = { ...original, pinned: true, hidden: true };
    assert.deepEqual(await read(), wrap([both]));
    assert.deepEqual(await accounts.profiles(), [both]);
    await accounts.renameProfile('first', 'Renamed');
    assert.deepEqual(await read(), wrap([{ ...both, label: 'Renamed' }]));
    await accounts.patchProfile('first', { hidden: false });
    assert.deepEqual(await read(), wrap([{ ...original, label: 'Renamed', pinned: true }]));
    await accounts.patchProfile('first', { label: 'Work', pinned: false });
    assert.equal(await readFile(file, 'utf8'), bytes);
    await accounts.patchProfile('first', { hidden: true, pinned: true });
    await accounts.patchProfile('first', {});
    assert.deepEqual(await read(), wrap([{ ...both, label: '' }]));
    await accounts.removeProfile('first');
    assert.deepEqual(await read(), wrap([]));
    assert.deepEqual(await accounts.profiles(), []);
  });
}
