import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { registry } from '../dist/providers/registry.js';
import { setVariable } from '../dist/providers/set-variable.js';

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

/** The npm README's key steps, from the same data as the add-account form. */
export function keysSection() {
  const { line, steps } = setVariable('OPENROUTER_BILLING_KEY');
  const numbered = (items) => items.map((item, index) => `${index + 1}. ${item}`).join('\n');
  return ['### Set the variable', numbered([`${steps[0]} \`${line}\``, ...steps.slice(1)]),
    ...Object.values(registry).filter(({ info }) => info.getKey).flatMap(({ info }) => [
      `### ${info.name}`, `[Make the key](${info.getKey.url}). Suggested variable: ${info.credentials.map(({ suggestedEnv }) => `\`${suggestedEnv}\``).join(' and ')}.`,
      numbered(info.getKey.steps)])].join('\n\n');
}

test('every key provider has short steps, and the README shows the same ones as the form', async () => {
  const keyed = Object.values(registry).filter(({ kind }) => kind === 'key');
  assert.equal(keyed.length, 11);
  for (const { info } of keyed) {
    assert.ok(info.getKey.steps.length >= 2 && info.getKey.steps.length <= 4, info.id);
    assert.equal(new URL(info.getKey.url).protocol, 'https:');
    if (info.scopeField) assert.match(info.getKey.steps.join(' '), / ID|short name/, info.id);
  }
  const readme = await readFile(new URL('../../usage-cli/README.md', import.meta.url), 'utf8');
  const section = readme.split(/^## Get the keys$/m)[1]?.split(/^## /m)[0];
  assert.ok(section?.includes(keysSection()), 'Replace the steps under "Get the keys" with:\n\n' + keysSection());
});

test('the steps for a variable stop a running Subset first and start it again last', () => {
  const { steps } = setVariable('OPENROUTER_BILLING_KEY');
  assert.match(steps[0], /stop it with Ctrl-C/);
  assert.match(steps.at(-1), /^Start Subset again from this terminal/);
});

test('the command for a variable takes a pasted key and never holds it', () => {
  const { line } = setVariable('OPENROUTER_BILLING_KEY');
  assert.doesNotMatch(line, /=|"/);
  const run = spawnSync('bash', ['-c', `${line} && printenv OPENROUTER_BILLING_KEY`], { input: 'test-api-token\n', encoding: 'utf8', timeout: 5000 });
  assert.equal(run.stdout, 'test-api-token\n');
});
