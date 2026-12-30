import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, fits, launchBrowser, open, scenario } from './browser.mjs';
import { coding } from './stories.mjs';
import { rowsOf, sameWidth, tiles } from './tiles.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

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
