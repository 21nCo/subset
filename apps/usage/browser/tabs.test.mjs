import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { button, launchBrowser, scenario, sizes } from './browser.mjs';
import { settings } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const home = (tab) => tab.getByRole('heading', { name: 'Spend this period', exact: true }).waitFor();
const soon = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Holds the requests of all tabs to this path until both tabs have sent theirs, or 1.5 s have shown that they take turns.
 * Then `before` runs, and they go on together.
 */
async function gather(context, path, method, before = async () => {}) {
  let waiting = 0, open;
  const both = async () => {
    for (const since = Date.now(); waiting < 2 && Date.now() - since < 1500;) await soon(20);
    await before();
  };
  await context.route(path, async (route) => {
    if (route.request().method() === method) {
      waiting++;
      await (open ??= both());
    }
    await route.continue();
  });
}
async function secondTab(page) {
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(3500);
  return tab;
}

/** Both tabs read the accounts, also after a reload, and each lists one browser: its own. */
async function areOneBrowser(tabs) {
  for (const tab of tabs) await home(tab);
  for (const tab of tabs) {
    await tab.reload();
    await home(tab);
    const panel = await settings(tab, 'Browsers', sizes[0].width);
    await panel.getByText('Only this browser can open Subset Usage.').waitFor();
    assert.equal(await panel.locator('li').filter({ has: tab.locator('.who') }).count(), 1);
  }
}

test('two tabs that open a link each at the same time are one browser', { timeout: 30000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    const tabs = [page, await secondTab(page)];
    await gather(page.context(), '**/api/session', 'POST');
    await Promise.all(tabs.map((tab) => tab.goto(server.openingUrl())));
    await areOneBrowser(tabs);
  });
});

test('two tabs that are allowed at the same time are one browser', { timeout: 30000 }, async () => {
  const allowFailure = (url, status) => url.includes('/api/') && (status === undefined || status === 401);
  await scenario(browser, { allowFailure }, async ({ page, server }) => {
    const tabs = [page, await secondTab(page)];
    await gather(page.context(), '**/api/browser-request/*', 'GET', async () => {
      for (const count of [1, 2]) {
        while (server.windows() < count) await soon(20);
        server.answerWindow('yes');
      }
      await soon(50);
    });
    for (const tab of tabs) await tab.goto(server.origin);
    for (const tab of tabs) await button(tab, 'Use this browser').click();
    await areOneBrowser(tabs);
  });
});

test('the address stays without the link when Usage did not answer', { timeout: 30000 }, async () => {
  const allowFailure = (url, status) => url.includes('/api/') && (status === undefined || status === 401);
  await scenario(browser, { allowFailure }, async ({ page, server }) => {
    const sent = [];
    await page.route('**/api/session', (route) => { sent.push(page.url()); return route.abort('connectionrefused'); });
    await page.goto(server.openingUrl());
    for (const open of [() => {}, () => page.reload()]) {
      await open();
      await button(page, 'Use this browser').waitFor();
      assert.equal(page.url(), `${server.origin}/`);
    }
    assert.deepEqual(sent, [`${server.origin}/`]);
  });
});
