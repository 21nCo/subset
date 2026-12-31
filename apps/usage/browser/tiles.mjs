import assert from 'node:assert/strict';
import { fits, settled } from './browser.mjs';
import { settings } from './stories.mjs';

/** Every account on the page: its card, its place and its width. */
export const tiles = async (page) => {
  await settled(page);
  const over = await page.locator('.phead').evaluateAll((heads) => heads.filter((head) => head.scrollWidth > head.clientWidth).map((head) => head.textContent));
  assert.deepEqual(over, [], 'a header runs out of its card');
  // A name of one word stands on one line.
  const broken = await page.locator('.phead h3').evaluateAll((names) => names.filter((name) => !/\s/.test(name.textContent.trim()) && name.offsetHeight > 30).map((name) => name.textContent));
  assert.deepEqual(broken, [], 'a name breaks inside a word');
  return page.locator('.cols').evaluateAll((cards) => cards.map((card) =>
    [...card.children].filter((tile) => !tile.ariaHidden).map((tile) => {
      const { left, top, width } = tile.getBoundingClientRect();
      return { left: Math.round(left), top: Math.round(top), width };
    })));
};
export const rowsOf = (card) => [...new Set(card.map(({ top }) => top))].map((top) => card.filter((tile) => tile.top === top).length);
export const most = (cards) => Math.max(...cards.flatMap(rowsOf));
export const sameWidth = (cards, label) => {
  const widths = cards.flat().map(({ width }) => width);
  assert.ok(Math.max(...widths) - Math.min(...widths) < .5, `${label}: accounts from ${Math.min(...widths)} to ${Math.max(...widths)} px wide`);
};
export async function choose(page, setting, value, kind) {
  const look = await settings(page, 'Appearance', 1440);
  if (kind) await look.getByLabel('Cards for').selectOption({ label: kind });
  await look.getByRole('radiogroup', { name: setting }).or(look.getByRole('group', { name: setting })).getByText(value, { exact: true }).click();
  await fits(page, 'Appearance');
  await page.keyboard.press('Escape');
  await look.waitFor({ state: 'hidden' });
}
