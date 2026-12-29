import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { registry } from '../dist/providers/registry.js';

async function providerRows(path) {
  const readme = await readFile(new URL(path, import.meta.url), 'utf8');
  const table = readme.split(/^## Providers\r?$/m)[1]?.split(/^## /m)[0];
  assert.ok(table, `${path} needs a Providers section`);
  return table.trim().split(/\r?\n/).filter((line) => line.startsWith('|')).slice(2).map((line) => {
    const [name, measures, credential, verification] = line.split('|').slice(1, -1).map((cell) => cell.trim());
    const match = / \(`([a-z0-9-]+)`\)$/.exec(name);
    assert.ok(match && measures && credential, `${path} has an incomplete provider row: ${line}`);
    return { id: match[1], measures, credential, verification };
  });
}

test('both Usage READMEs list every registered provider once with matching readings and keys', async () => {
  const core = await providerRows('../README.md');
  const cli = await providerRows('../../usage-cli/README.md');
  assert.deepEqual(core.map(({ id }) => id).sort(), Object.keys(registry).sort());
  assert.deepEqual(cli, core);
});
