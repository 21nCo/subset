import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { at, button, chartsDrawn, dialog, launchBrowser, open, scenario, settled, sizes } from './browser.mjs';
import { coding, detail } from './stories.mjs';

const chromiumOnly = (process.env.USAGE_BROWSER ?? 'chromium') === 'chromium';
/** Headless Chromium hides scrollbars, and a page's simulated pixel density does not change its layout as a real screen's does. */
const launchVisible = (width) => chromiumOnly ? chromium.launch({ timeout: 15000, ignoreDefaultArgs: ['--hide-scrollbars'],
  args: ['--force-device-scale-factor=2', `--window-size=${width},1000`] }) : launchBrowser();

/** Every graph on the page, with what a scrollbar would take from it. */
const graphs = async (page, place, least = 1) => {
  await chartsDrawn(page);
  await settled(page);
  const found = await page.locator('.trend .room:visible').evaluateAll((rooms) => rooms.map((room) => ({
    bars: [room.offsetWidth - room.clientWidth, room.offsetHeight - room.clientHeight],
    scrolls: ['overflowX', 'overflowY'].some((side) => ['auto', 'scroll'].includes(getComputedStyle(room)[side])),
    wider: room.querySelector('svg').getBoundingClientRect().width - room.getBoundingClientRect().width,
  })));
  assert.ok(found.length >= least, `${place} has ${found.length} graphs`);
  for (const [index, { bars, scrolls, wider }] of found.entries()) {
    assert.deepEqual(bars, [0, 0], `Graph ${index + 1} of ${place} has scrollbars`);
    assert.equal(scrolls, false, `Graph ${index + 1} of ${place} can scroll`);
    assert.ok(wider <= .02, `Graph ${index + 1} of ${place} is ${wider}px wider than its place`);
  }
};

for (const width of [1280, 1311]) test(`${width}px: no graph has scrollbars where they always show`, { timeout: 40000 }, async () => {
  const browser = await launchVisible(width);
  try {
    // The window gives the size: a set viewport would also set the pixel density back to 1.
    const windowed = { newContext: (options) => browser.newContext(chromiumOnly ? { ...options, viewport: null } : options) };
    await scenario(windowed, { set: 'states', viewport: { width, height: 1000 } }, async ({ page, server }) => {
      await open(page, server);
      if (chromiumOnly) assert.deepEqual(await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement('div'));
        probe.style.cssText = 'width:50px;height:50px;overflow:scroll';
        const shown = probe.offsetWidth > probe.clientWidth;
        probe.remove();
        return [shown, devicePixelRatio];
      }), [true, 2], 'Scrollbars must show, at the density of a Mac');
      await coding(page);
      await graphs(page, 'AI coding passes', 5);
      for (const [path, name] of [['sandbox', 'Sandboxes and CI'], ['hosting', 'Hosting and cloud'], ['ai', 'AI platforms'],
        ['saas', 'Other SaaS'], ['coding/claude-code', /^Claude/]]) {
        await at(page, path, name);
        await graphs(page, String(name));
      }
      await detail(page, 'Instabox Studio');
      await graphs(page, 'the account window');
      await button(dialog(page, 'Account'), 'Expand trend chart of Instabox Studio').click();
      await dialog(page, 'Studio trend').waitFor();
      await graphs(page, 'the large graphs', 2);
    });
  } finally { await browser.close(); }
});

test('the message for a graph that could not be loaded is whole in a narrow card', { timeout: 20000 }, async () => {
  const browser = await launchBrowser();
  try {
    const chart = /\/assets\/TrendChart(?:-[^/?]+)?\.js/;
    await scenario(browser, { set: 'states', viewport: sizes[1], allowFailure: (url) => chart.test(url) }, async ({ page, server }) => {
      await page.route(chart, (route) => route.fulfill({ status: 404, body: '' }));
      await open(page, server);
      await at(page, 'sandbox', 'Sandboxes and CI');
      const message = page.locator('#account-insta .trend .room p');
      await message.filter({ hasText: /could not be loaded\. .*60\.00.*today so far/ }).waitFor();
      const [text, room, card] = await Promise.all([message, page.locator('#account-insta .trend .room'), page.locator('#account-insta')]
        .map((item) => item.evaluate((node) => { const { left, right, bottom } = node.getBoundingClientRect(); return { left, right, bottom, hidden: node.scrollWidth - node.clientWidth }; })));
      assert.ok(room.bottom > 0 && text.bottom <= room.bottom + .5 && room.bottom <= card.bottom + .5, 'The message ends inside its card');
      assert.ok(text.left >= room.left - .5 && text.right <= room.right + .5 && text.hidden <= 0, 'No word is cut at the side');
      await coding(page);
      const short = page.locator('#account-current .trend .room p');
      await short.waitFor();
      assert.equal(await short.innerText(), 'The chart could not be loaded.');
    });
  } finally { await browser.close(); }
});

test('without a window of the system the page names the command of this installation', { timeout: 15000 }, async () => {
  const browser = await launchBrowser();
  try {
    await scenario(browser, { viewport: sizes[1], allowFailure: (url, status) => url.includes('/api/') && (status === undefined || status === 401) }, async ({ page, server }) => {
      await page.goto(server.origin);
      await page.getByRole('button', { name: 'Use this browser' }).click();
      await page.getByRole('heading', { name: 'Choose Allow on your Mac' }).waitFor();
      server.answerWindow('unavailable');
      await page.getByText('Run subset-usage serve --no-open and open the link it prints in this browser.').waitFor();
    });
  } finally { await browser.close(); }
});
