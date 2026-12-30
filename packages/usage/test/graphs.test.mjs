import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runnerImport } from 'vite';
import { dashboardAccounts, previewTime } from './fixtures/dashboard-accounts.mjs';

const load = async (name) => (await runnerImport(fileURLToPath(new URL(`../src/dashboard/${name}.ts`, import.meta.url)), { configFile: false })).module;
const { calculated, daysHeld, graphNote, starts } = await load('graphs');
const { readDashboard } = await load('live');
const data = dashboardAccounts();
const everyday = () => readDashboard(data.status, data.history, previewTime, data.measures, data.profiles.profiles).accounts;
const N = null;
const find = (provider, name) => everyday().find((account) => account.provider === provider && account.name === name);

test('a line waits for a second day with a reading, a bar for one known day', () => {
  assert.equal(starts([N, N, N, 5], false), 'The graph starts tomorrow');
  assert.equal(starts([N, 5, N, N], false), 'The graph starts with the next readings');
  assert.equal(starts([5, N, N, 4], false), '');
  assert.equal(starts([N, N, N, N], true), 'The graph starts tomorrow');
  assert.equal(starts([N, N, N, 2], true), '');
});

test('a bar after a missing day says how many days it holds', () => {
  assert.equal(daysHeld([1, 2, N, 4], 3), 2);
  assert.equal(daysHeld([1, 2, 3, 4], 3), 1);
  assert.equal(daysHeld([N, N, 3], 2), 1);
});

test('only the providers that report days are not marked as calculated', () => {
  const reported = [...new Set(everyday().filter((account) => !calculated(account)).map((account) => account.provider))].sort();
  assert.deepEqual(reported, ['openrouter', 'vercel']);
});

test('the sample accounts show every state of the graphs', () => {
  assert.equal(starts(find('instabox', 'Lab').credits[0].past, false), 'The graph starts tomorrow');
  const studio = find('instabox', 'Studio');
  assert.equal(studio.credits[0].past[2], N); assert.equal(studio.spend.past[2], N);
  assert.ok(studio.credits[0].past[5] > studio.credits[0].past[4]);
  assert.equal(find('openrouter', 'Personal').spend.past.at(-1), N);
  assert.ok(find('boat', 'Personal').credits[0].past.at(-1) < 0);
  assert.equal(find('gamma', 'Studio').spend, undefined);
  for (const account of everyday()) for (const value of account.spend?.past ?? []) assert.ok(value === N || value >= 0);
  assert.match(graphNote([studio]), /calculated.*lighter bar.*no reading on Dec 13.*went up on Dec 16/);
});
