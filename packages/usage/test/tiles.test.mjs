import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runnerImport } from 'vite';

const { columns, columnsOf, emptyPlaces } = (await runnerImport(
  fileURLToPath(new URL('../src/dashboard/tiles.ts', import.meta.url)), { configFile: false })).module;
// The page without the space around it: at most 1216 px, and 1136 px in a 1440 px window with a scrollbar.
const full = [1216, 1136];

test('the page has 5, 4 or 3 columns at full width, whatever a provider has', () => {
  for (const width of full) assert.deepEqual(['small', 'medium', 'large'].map((size) => columns(width, size)), [5, 4, 3]);
  assert.equal(columns(180, 'large'), 1);
});

test('Home fits seven short accounts at full width, and five large ones', () => {
  for (const width of full) assert.deepEqual(['medium', 'large'].map((size) => columns(width, size, true)), [7, 5]);
  // Nothing narrower than Medium leaves room for names there.
  for (const width of [...full, 907, 700]) assert.equal(columns(width, 'small', true), columns(width, 'medium', true));
});

test('a provider takes one column for each account up to the full row, and its last row keeps its empty places', () => {
  const rows = (accounts, cols) => { const per = columnsOf(accounts, cols); return [per, Math.ceil(accounts / per), emptyPlaces(accounts, per)]; };
  assert.deepEqual([1, 3, 5, 6, 7].map((count) => rows(count, 5)), [[1, 1, 0], [3, 1, 0], [5, 1, 0], [5, 2, 4], [5, 2, 3]]);
  assert.deepEqual([1, 3, 5, 6, 7].map((count) => rows(count, 4)), [[1, 1, 0], [3, 1, 0], [4, 2, 3], [4, 2, 2], [4, 2, 1]]);
  assert.deepEqual([1, 3, 5, 6, 7].map((count) => rows(count, 3)), [[1, 1, 0], [3, 1, 0], [3, 2, 1], [3, 2, 0], [3, 3, 2]]);
});
