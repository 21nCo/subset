import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './served.js';

const soon = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Holds the requests of all tabs to this path until both tabs have sent theirs, or 1.5 s have shown that they take turns.
 * Then `before` runs, and they go on together.
 */
async function gather(context: BrowserContext, path: string, method: string, before = async () => {}) {
  let waiting = 0;
  let open: Promise<void> | undefined;
  const both = async () => {
    for (const since = Date.now(); waiting < 2 && Date.now() - since < 1_500;) await soon(20);
    await before();
  };
  await context.route(path, async (route) => {
    if (route.request().method() === method) {
      waiting += 1;
      await (open ??= both());
    }
    await route.continue();
  });
}

/** Both tabs show the board, each works, and the list has one browser, which is the one of the tab that looks. */
async function areOneBrowser(tabs: Page[]) {
  for (const tab of tabs) await expect(tab.getByRole('article', { name: 'Tea' })).toBeVisible();
  for (const [index, name] of (['Pause', 'Resume'] as const).entries()) await tabs[index].getByRole('button', { name, exact: true }).click();
  await expect(tabs[0].getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  for (const tab of tabs) {
    await tab.reload();
    await expect(tab.getByRole('article', { name: 'Tea' })).toBeVisible();
    await tab.getByRole('button', { name: 'Appearance' }).click();
    const rows = tab.getByRole('group', { name: 'Browsers' }).getByRole('listitem');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('This browser');
  }
}

test('two tabs that open a link each at the same time are one browser', async ({ context, appBoard }) => {
  appBoard.run('start', '25m', '--name', 'Tea');
  const links = [await appBoard.link(), await appBoard.link()];
  await gather(context, '**/api/session', 'POST');
  const tabs = [await context.newPage(), await context.newPage()];
  await Promise.all(tabs.map((tab, index) => tab.goto(links[index])));
  await areOneBrowser(tabs);
});

test('two tabs that are allowed at the same time are one browser', async ({ context, appBoard }) => {
  appBoard.run('start', '25m', '--name', 'Tea');
  const tabs = [await context.newPage(), await context.newPage()];
  await gather(context, '**/api/browser-request/*', 'GET', async () => {
    appBoard.allow();
    while (appBoard.allowed() < 2) await soon(20);
    await soon(100); // The program reads the second answer.
  });
  for (const tab of tabs) await tab.goto(appBoard.address);
  for (const tab of tabs) await tab.getByRole('button', { name: 'Use this browser' }).click();
  await areOneBrowser(tabs);
});

for (const end of ['stays open', 'is closed'] as const) {
  test(`a tab whose exchange is never answered holds up no other tab when it ${end}`, async ({ context, appBoard }) => {
    appBoard.run('start', '25m', '--name', 'Tea');
    const [silent, tab] = [await context.newPage(), await context.newPage()];
    let asked = false;
    await silent.route('**/api/session', () => { asked = true; });
    await silent.goto(await appBoard.link());
    await expect.poll(() => asked).toBe(true);
    const opened = tab.goto(await appBoard.link());
    if (end === 'is closed') await silent.close();
    await opened;
    await expect(tab.getByRole('article', { name: 'Tea' })).toBeVisible({ timeout: end === 'is closed' ? 2_500 : 4_900 });
    // The silent tab gives up by itself and then has the session of the other one.
    if (end === 'stays open') await expect(silent.getByRole('article', { name: 'Tea' })).toBeVisible({ timeout: 10_000 });
  });
}

test('a request whose answer never comes holds up no other tab', async ({ context, appBoard }) => {
  appBoard.run('start', '25m', '--name', 'Tea');
  const [silent, tab] = [await context.newPage(), await context.newPage()];
  let asked = false;
  await silent.route('**/api/browser-request/*', () => { asked = true; });
  await silent.goto(appBoard.address);
  await silent.getByRole('button', { name: 'Use this browser' }).click();
  await expect.poll(() => asked).toBe(true);
  await tab.goto(await appBoard.link());
  await expect(tab.getByRole('article', { name: 'Tea' })).toBeVisible({ timeout: 4_900 });
});

test('an Allow counts when its answer takes longer than ten seconds', async ({ page, appBoard }) => {
  test.setTimeout(30_000);
  appBoard.run('start', '25m', '--name', 'Tea');
  let asked = 0;
  await page.route('**/api/browser-request/*', async (route) => {
    asked += 1;
    if (asked > 1) return route.continue();
    appBoard.allow();
    while (appBoard.allowed() < 1) await soon(20);
    await soon(100); // The program reads the answer.
    const response = await route.fetch();
    await soon(11_000);
    await route.fulfill({ response }).catch(() => {}); // The page may have ended the call.
  });
  await page.goto(appBoard.address);
  await page.getByRole('button', { name: 'Use this browser' }).click();
  await expect(page.getByRole('article', { name: 'Tea' })).toBeVisible({ timeout: 20_000 });
  expect(asked).toBe(1);
});

test('the wait for the turn takes nothing from the time a link has for its answer', async ({ context, appBoard }) => {
  test.setTimeout(30_000);
  appBoard.run('start', '25m', '--name', 'Tea');
  const links = [await appBoard.link(), await appBoard.link()];
  const [silent, tab] = [await context.newPage(), await context.newPage()];
  let asked = false;
  await silent.route('**/api/session', () => { asked = true; });
  let sent = 0;
  await tab.route('**/api/session', async (route) => {
    sent += 1;
    await soon(3_500);
    await route.continue().catch(() => {}); // The page may have ended the call.
  });
  await silent.goto(links[0]);
  await expect.poll(() => asked).toBe(true);
  await tab.goto(links[1]);
  await expect(tab.getByRole('article', { name: 'Tea' })).toBeVisible({ timeout: 10_000 });
  expect(sent).toBe(1);
});

test('the address stays without the link when Timer did not answer', async ({ page, appBoard }) => {
  const link = await appBoard.link();
  const sent: string[] = [];
  await page.route('**/api/session', (route) => { sent.push(page.url()); return route.abort('connectionrefused'); });
  await page.goto(link);
  await expect(page.getByRole('button', { name: 'Use this browser' })).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(page.url()).toBe(`${appBoard.address}/`);
  expect(sent).toEqual([`${appBoard.address}/`]);
});

test('a link that was used before leaves the address for good', async ({ context, page, appBoard }) => {
  const link = await appBoard.link();
  await page.goto(link);
  await expect(page.getByRole('status').first()).toBeEmpty();
  await context.clearCookies();
  const sent: string[] = [];
  page.on('request', (request) => { if (request.url().endsWith('/api/session')) sent.push(request.url()); });
  await page.goto('about:blank');
  await page.goto(link);
  await expect(page.getByRole('button', { name: 'Use this browser' })).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(page.url()).toBe(`${appBoard.address}/`);
  expect(sent).toHaveLength(1);
});
