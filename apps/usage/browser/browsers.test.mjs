import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { namedControls } from './accessibility.mjs';
import { button, fits, launchBrowser, open, scenario, sizes } from './browser.mjs';
import { settings } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const focused = (item) => item.evaluate((element) => element === document.activeElement);

for (const [viewport, mode] of [[sizes[0], 'light'], [sizes[1], 'dark']]) {
  test(`${viewport.width}px ${mode}: the browsers, Undo and removing all others`, { timeout: 25000 }, async () => {
    await scenario(browser, { viewport, mode }, async ({ page, server }) => {
      server.addBrowsers();
      await open(page, server);
      const panel = await settings(page, 'Browsers', viewport.width);
      await panel.getByText('These browsers can open Subset Usage. A removed one has to ask again.').waitFor();
      const rows = panel.locator('li').filter({ has: page.locator('.who') });
      const read = async () => (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());
      assert.deepEqual(await read(), ['Chrome In use now · Allowed today, 12:00 PM This browser', 'Chrome Last used today, 11:40 AM · Allowed Dec 4 Remove',
        'Firefox Last used Dec 15 · Allowed Dec 9 Remove', 'Chrome Last used Nov 28 · Allowed Nov 21 Remove']);
      assert.equal(await panel.getByText('have to ask again when Subset Usage stops').count(), 0);
      await fits(page, 'Browsers');
      await namedControls(page.locator('body'));

      await button(panel, /^Remove Firefox/).click();
      await panel.getByText('Firefox removed.', { exact: true }).waitFor();
      assert.equal(await rows.count(), 3);
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Undo');
      await button(panel, 'Undo').click();
      await button(panel, /^Remove Firefox/).waitFor();
      assert.equal(await panel.getByText('Firefox removed.').count(), 0);

      await button(panel, 'Remove all others…').click();
      await panel.getByText('Remove 3 browsers? Each has to ask again.').waitFor();
      assert.equal(await focused(button(panel, 'Keep')), true);
      await button(panel, 'Keep').click();
      await button(panel, 'Remove all others…').click();
      await button(panel, 'Remove 3').click();
      await panel.getByText('Only this browser can open Subset Usage. Another one asks when you open the address in it.').waitFor();
      await panel.getByText('3 browsers removed.', { exact: true }).waitFor();
      assert.equal(await rows.count(), 1);
      assert.equal(await button(panel, /^Remove/).count(), 0);
    });
  });
}

test('one other browser has no Remove all, and a sign-in that does not last says so', { timeout: 20000 }, async () => {
  for (const update of [false, true]) await scenario(browser, { viewport: sizes[1] }, async ({ page, server }) => {
    server.addBrowsers(1);
    server.change({ lasting: false, update });
    await open(page, server);
    const panel = await settings(page, 'Browsers', 390);
    await panel.getByText('These browsers have to ask again when Subset Usage stops.').waitFor();
    assert.equal(await panel.getByText('npm install -g devroll@latest', { exact: true }).count(), update ? 1 : 0);
    assert.equal(await button(panel, 'Remove all others…').count(), 0);
    await fits(page, 'Browsers that do not last');
  });
});

test('browsers that do not say their name are told apart by their times', { timeout: 20000 }, async () => {
  await scenario(browser, { viewport: sizes[0] }, async ({ page, server }) => {
    server.addBrowsers(2, { unnamed: true });
    server.change({ browser: null });
    await open(page, server);
    const panel = await settings(page, 'Browsers', sizes[0].width);
    const rows = panel.locator('li').filter({ has: page.locator('.who') });
    await rows.first().waitFor();
    const [mine, ...others] = (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());
    assert.match(mine, /^Unnamed browser In use now · Allowed today, .* This browser$/);
    assert.deepEqual(others, ['Unnamed browser Last used today, 11:40 AM · Allowed Dec 4 Remove', 'Unnamed browser Last used Dec 15 · Allowed Dec 9 Remove']);
    await button(panel, 'Remove Unnamed browser, last used Dec 15, allowed Dec 9').click();
    await panel.getByText('Unnamed browser removed.', { exact: true }).waitFor();
    await fits(page, 'Browsers without a name');
  });
});
