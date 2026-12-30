import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, button, fits, launchBrowser, open, openAgent, scenario } from './browser.mjs';
import { coding, settings } from './stories.mjs';
import { choose, most, rowsOf, sameWidth, tiles } from './tiles.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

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

// Widths at which the narrower space around a compact page would make room for one more column.
for (const width of [1440, 1400, 1383, 1024]) {
  test(`the density leaves the columns as they are, and the tile size leaves the spacing, at ${width} px`, { timeout: 30000 }, async () => {
    const spacing = (page) => page.locator('.cols .col').first().evaluate((node) => {
      const { paddingTop, paddingLeft, rowGap } = getComputedStyle(node);
      return [paddingTop, paddingLeft, rowGap, getComputedStyle(node.closest('.grid')).columnGap];
    });
    await scenario(browser, { set: 'tiles', viewport: { width, height: 1000 } }, async ({ page, server }) => {
      await open(page, server);
      await coding(page);
      // The page behind the open settings changes at once.
      const look = await settings(page, 'Appearance', width);
      const seen = [];
      for (const density of ['Comfortable', 'Compact']) {
        await look.getByText(density, { exact: true }).click();
        const spaces = [], columns = [];
        for (const size of ['Small', 'Medium', 'Large']) {
          await look.getByText(size, { exact: true }).click();
          spaces.push(await spacing(page));
          columns.push((await tiles(page)).map(rowsOf));
        }
        assert.deepEqual(spaces[0], spaces[1]);
        assert.deepEqual(spaces[0], spaces[2]);
        assert.notDeepEqual(columns[0], columns[2]);
        seen.push({ space: spaces[0], columns });
      }
      assert.notDeepEqual(seen[0].space, seen[1].space);
      assert.deepEqual(seen[0].columns, seen[1].columns);
    });
  });
}

test('the agent view has one column at 640 px and less, and equal accounts above', { timeout: 30000 }, async () => {
  for (const [width, columns] of [[390, 1], [640, 1], [1000, 6]]) {
    await scenario(browser, { set: 'tiles', viewport: { width, height: 900 } }, async ({ page, server }) => {
      const root = await openAgent(page, server, 'light');
      await button(root, /^Show all \d+ accounts$/).click();
      const cards = await tiles(root);
      sameWidth(cards, `Agent view at ${width} px`);
      assert.equal(new Set(cards.flat().map(({ left }) => left)).size, columns);
      await fits(root, `Agent view at ${width} px`);
    });
  }
});
