import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, button, chartsDrawn, dialog, launchBrowser, modes, open, scenario, settled, sizes } from './browser.mjs';
import { coding, detail } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

const chartChunk = /\/assets\/TrendChart(?:-[^/?]+)?\.js(?:\?.*)?$/;
const geometry = (page) => page.evaluate(() => ({
  height: document.documentElement.scrollHeight,
  cards: [...document.querySelectorAll('main article, main .card')].map((card) => {
    const { x, y, width, height } = card.getBoundingClientRect();
    return { name: card.querySelector('h2,h3')?.textContent?.trim(), x, y: y + scrollY, width, height };
  }),
}));

for (const viewport of sizes) for (const mode of modes) {
  test(`${viewport.width}px ${mode}: chart chunks do not move any card or the page`, { timeout: 16000 }, async () => {
    await scenario(browser, { viewport, mode }, async ({ page, server }) => {
      const caught = Promise.withResolvers();
      const release = Promise.withResolvers();
      await page.route(chartChunk, async (route) => {
        caught.resolve();
        await release.promise;
        await route.continue();
      });
      try {
        await open(page, server);
        await coding(page);
        await page.locator('.trend .room').first().waitFor();
        let timer;
        try {
          await Promise.race([caught.promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('The chart chunk request was not intercepted')), 3500);
          })]);
        } finally { clearTimeout(timer); }
        await settled(page);
        assert.equal(await page.locator('.trend .room svg').count(), 0, 'The chunk must still be held');
        const before = await geometry(page);
        assert.ok(before.cards.length > 1, 'Measure the full kind page');
        release.resolve();
        await chartsDrawn(page);
        await settled(page);
        const after = await geometry(page);
        assert.deepEqual(after.cards.map(({ name }) => name), before.cards.map(({ name }) => name));
        before.cards.forEach((card, index) => {
          for (const dim of ['x', 'y', 'width', 'height']) {
            assert.ok(Math.abs(card[dim] - after.cards[index][dim]) <= 1,
              `${card.name} ${dim} changed from ${card[dim]} to ${after.cards[index][dim]}`);
          }
        });
        assert.ok(Math.abs(before.height - after.height) <= 1, `Page height moved from ${before.height} to ${after.height}`);
      } finally { release.resolve(); }
    });
  });
}

test('money graphs name the values, dates, gaps, units and how days were obtained', { timeout: 22000 }, async () => {
  await scenario(browser, { set: 'states' }, async ({ page, server }) => {
    await open(page, server);
    await at(page, 'sandbox', 'Sandboxes and CI');
    for (const [id, words] of [
      ['insta', [/60\.00/, /top.up|no reading|unknown/i]],
      ['boat', [/3\.10|3\.1/, /owed|below zero|−|-/i]],
    ]) {
      const card = page.locator(`#account-${id}`);
      await card.getByRole('img', { name: /trend|balance|spend/i }).first().waitFor();
      const text = (await card.getByRole('img').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))).join(' ');
      for (const word of words) assert.match(text, word);
    }
    const panel = await detail(page, 'Instabox Studio');
    await button(panel, 'Expand trend chart of Instabox Studio').focus();
    await button(panel, 'Expand trend chart of Instabox Studio').click();
    const trends = dialog(page, 'Studio trend');
    await trends.getByRole('img', { name: /from .* to .*4\.20.*calculated.*UTC/i }).first().waitFor();
    await trends.getByText(/today so far/i).first().waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const noHistory = await detail(page, 'OpenRouter First day');
    await noHistory.getByText(/trend starts|graph starts|more readings|not enough history/i).first().waitFor();
    await page.keyboard.press('Escape');
    const oneDay = await detail(page, 'Instabox Lab');
    await oneDay.getByText('The graph starts tomorrow', { exact: true }).waitFor();
    assert.equal(await oneDay.getByRole('img', { name: /last 8 days/i }).count(), 0);
    await page.keyboard.press('Escape');
    const app = await detail(page, 'Gamma Studio');
    await app.getByRole('img', { name: /credits/i }).first().waitFor();
    assert.equal(await app.getByRole('img', { name: /spend/i }).count(), 0);
    await page.keyboard.press('Escape');
    const billed = await detail(page, 'Vercel Studio');
    await billed.getByRole('img', { name: /\$0\.00.*reported.*America\/Los_Angeles/i }).first().waitFor();
  });
});
