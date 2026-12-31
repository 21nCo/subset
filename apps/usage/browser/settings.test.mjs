import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, button, heading, launchBrowser, open, scenario } from './browser.mjs';
import { coding, settings } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const browserPreference = (page, key) => page.evaluate((key) => localStorage.getItem(`subset.usage.${key}`), key);

async function choose(panel, name) {
  await panel.getByText(name, { exact: true }).click();
}

test('dashboard look settings, per-kind overrides, refresh and provider choices persist; Back and reload keep the page', { timeout: 25000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    await open(page, server);
    await coding(page);
    await button(page.locator('h3'), 'Claude').click();
    await heading(page, /^Claude/).waitFor();
    assert.match(page.url(), /#\/coding\/claude-code$/);
    await page.reload();
    await heading(page, /^Claude/).waitFor();
    await page.goBack();
    // In Playwright's Firefox a reload adds an entry of its own; the browser itself does not.
    if (page.url().endsWith('/coding/claude-code')) await page.goBack();
    await heading(page, 'AI coding passes').waitFor();
    await page.goForward();
    await heading(page, /^Claude/).waitFor();
    await button(page, 'Back to AI coding passes').click();
    await heading(page, 'AI coding passes').waitFor();

    const refresh = await settings(page, 'Refresh', 1440);
    await choose(refresh, '15 min');
    await page.keyboard.press('Escape');
    const look = await settings(page, 'Appearance', 1440);
    await choose(look, 'Dark');
    const family = look.getByRole('radiogroup', { name: 'Colour scheme' }).locator('label').nth(1);
    const familyId = await family.locator('input').getAttribute('value');
    await family.click();
    await look.getByLabel('Cards for').selectOption({ label: 'AI coding passes' });
    await choose(look, 'Dots');
    await choose(look, 'Left');
    await look.getByRole('switch', { name: 'Trend charts' }).click();
    await page.keyboard.press('Escape');
    await button(page, /^Show or hide on Claude cards/).click();
    const weekly = page.getByRole('switch', { name: /Weekly.*Opus/i });
    const label = await weekly.getAttribute('aria-label');
    await weekly.click();
    await page.keyboard.press('Escape');
    await page.reload();
    await heading(page, 'AI coding passes').waitFor();
    const saved = JSON.parse(await browserPreference(page, 'look'));
    assert.deepEqual(saved.kinds.coding, { bars: 'dots', percent: 'left', trends: false });
    assert.ok(saved.off['claude-code'].some((part) => part === `quota:${label}`));
    assert.equal(await browserPreference(page, 'autoRefresh'), '15');
    assert.equal(await page.locator('.ui-root').getAttribute('data-ui-mode'), 'dark');
    assert.equal(await page.locator('.ui-root').getAttribute('data-ui-scheme'), familyId);
    assert.equal(await page.locator('#account-current .trend').count(), 0);
    await button(page, /^Show or hide on Claude cards/).click();
    assert.equal(await page.getByRole('switch', { name: label, exact: true }).getAttribute('aria-checked'), 'false');
    await page.keyboard.press('Escape');
    await Promise.all([
      page.waitForResponse((response) => response.url() === `${server.origin}/api/status`, { timeout: 3500 }),
      page.keyboard.press('r'),
    ]);
  });
});

test('old dashboard preferences carry over once and the server retains migrated pins', { timeout: 14000 }, async () => {
  const storage = { percentMode: 'remaining', showTrends: 'false', showCredits: 'false', sort: 'expiring',
    theme: 'dark', autoRefresh: '30', pinned: JSON.stringify(['current', 'no-such-account']),
    'mcp.sort': 'recent', 'mcp.trends': 'true' };
  await scenario(browser, { storage }, async ({ page, server }) => {
    await open(page, server);
    await page.waitForFunction(() => localStorage.getItem('subset.usage.pinsMoved') === 'true');
    const look = JSON.parse(await browserPreference(page, 'look'));
    assert.equal(look.percent, 'left');
    assert.equal(look.trends, false);
    assert.equal(look.money, false);
    assert.equal(look.order, 'expiring');
    assert.equal(await page.locator('.ui-root').getAttribute('data-ui-mode'), 'dark');
    assert.equal(await browserPreference(page, 'autoRefresh'), '30');
    assert.equal(await browserPreference(page, 'mcp.look'), null);
    assert.equal(await browserPreference(page, 'pinned'), storage.pinned);
    assert.equal(server.snapshot().status.accounts.find(({ id }) => id === 'current').pinned, true);
    assert.equal(server.requests.filter((route) => route === 'PATCH /api/profiles/current').length, 1);
    assert.ok(!server.requests.includes('PATCH /api/profiles/no-such-account'));
    await at(page, 'coding', 'AI coding passes');
    await page.reload();
    await heading(page, 'AI coding passes').waitFor();
    assert.equal(server.requests.filter((route) => route === 'PATCH /api/profiles/current').length, 1);
  });
});
