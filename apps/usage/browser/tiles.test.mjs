import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, button, fits, launchBrowser, open, scenario, settled } from './browser.mjs';
import { coding, settings } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

/** Every account on the page: its card, its place and its width. */
const tiles = async (page) => {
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
const rowsOf = (card) => [...new Set(card.map(({ top }) => top))].map((top) => card.filter((tile) => tile.top === top).length);
const most = (cards) => Math.max(...cards.flatMap(rowsOf));
const sameWidth = (cards, label) => {
  const widths = cards.flat().map(({ width }) => width);
  assert.ok(Math.max(...widths) - Math.min(...widths) < .5, `${label}: accounts from ${Math.min(...widths)} to ${Math.max(...widths)} px wide`);
};
async function choose(page, setting, value, kind) {
  const look = await settings(page, 'Appearance', 1440);
  if (kind) await look.getByLabel('Cards for').selectOption({ label: kind });
  await look.getByRole('radiogroup', { name: setting }).or(look.getByRole('group', { name: setting })).getByText(value, { exact: true }).click();
  await fits(page, 'Appearance');
  await page.keyboard.press('Escape');
  await look.waitFor({ state: 'hidden' });
}

for (const mode of ['light', 'dark']) for (const [width, columns] of [[1600, 4], [1440, 4], [1280, 3], [1024, 3], [390, 1]]) {
  test(`every account is as wide as the others at ${width} px, ${mode}`, { timeout: 25000 }, async () => {
    await scenario(browser, { set: 'tiles', mode, viewport: { width, height: 1000 } }, async ({ page, server }) => {
      await open(page, server);
      await coding(page);
      const cards = await tiles(page);
      assert.deepEqual(cards.map((card) => card.length).sort(), [1, 1, 1, 2, 3, 4, 6, 7]);
      sameWidth(cards, `${width} px`);
      for (const card of cards) {
        const rows = rowsOf(card);
        assert.ok(rows.slice(0, -1).every((count) => count === columns), `${card.length} accounts stand ${rows}`);
        assert.equal(rows[0], Math.min(card.length, columns));
      }
      assert.ok(new Set(cards.flat().map(({ left }) => left)).size <= columns, 'accounts of different cards stand in line');
      await fits(page, `${width} px`);
      if (width === 390) return;
      await at(page, '', 'Home');
      sameWidth(await tiles(page), `Home at ${width} px`);
      await fits(page, `Home at ${width} px`);
    });
  });
}

test('the tile size sets the accounts in a row for one kind or for all, and stays after a reload', { timeout: 40000 }, async () => {
  await scenario(browser, { set: 'tiles' }, async ({ page, server }) => {
    await open(page, server);
    await coding(page);
    for (const [size, columns] of [['Small', 5], ['Large', 3]]) {
      await choose(page, 'Tile size', size, 'AI coding passes');
      const cards = await tiles(page);
      assert.equal(most(cards), columns, size);
      sameWidth(cards, size);
      await fits(page, size);
    }
    const others = async () => { await at(page, 'ai', 'AI platforms'); const cards = await tiles(page); await coding(page); return most(cards); };
    assert.equal(await others(), 4);
    await page.reload();
    await button(page.locator('h3'), 'Claude').waitFor();
    assert.equal(most(await tiles(page)), 3);
    await choose(page, 'Tile size', 'Small');
    assert.equal(most(await tiles(page)), 5);
    assert.equal(await others(), 5);
    await at(page, '', 'Home');
    assert.equal(most(await tiles(page)), 7);
  });
});

test('the density leaves the columns as they are, and the tile size leaves the spacing', { timeout: 60000 }, async () => {
  const spacing = (page) => page.locator('.cols .col').first().evaluate((node) => {
    const { paddingTop, paddingLeft, rowGap } = getComputedStyle(node);
    return [paddingTop, paddingLeft, rowGap, getComputedStyle(node.closest('.grid')).columnGap];
  });
  // Widths at which the narrower space around a compact page would make room for one more column.
  for (const width of [1440, 1400, 1383, 1024]) await scenario(browser, { set: 'tiles', viewport: { width, height: 1000 } }, async ({ page, server }) => {
    await open(page, server);
    await coding(page);
    const seen = [];
    for (const density of ['Comfortable', 'Compact']) {
      await choose(page, 'Density', density);
      const spaces = [], columns = [];
      for (const size of ['Small', 'Medium', 'Large']) {
        await choose(page, 'Tile size', size);
        spaces.push(await spacing(page));
        columns.push((await tiles(page)).map(rowsOf));
      }
      assert.deepEqual(spaces[0], spaces[1]);
      assert.deepEqual(spaces[0], spaces[2]);
      seen.push({ space: spaces[0], columns });
    }
    assert.notDeepEqual(seen[0].space, seen[1].space);
    assert.deepEqual(seen[0].columns, seen[1].columns, `${width} px`);
  });
});
