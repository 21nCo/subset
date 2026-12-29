import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, launchBrowser, open, scenario } from './browser.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

test('provider summary keeps readings that are hidden on cards', { timeout: 15000 }, async () => {
  const storage = { look: JSON.stringify({ off: { openrouter: ['credit'] } }) };
  await scenario(browser, { storage }, async ({ page, server }) => {
    await open(page, server);
    await at(page, 'ai/openrouter', 'OpenRouter');
    const summary = page.locator('dl[aria-label="OpenRouter at a glance"]');
    assert.match(await summary.innerText(), /Credits left[^$]*\$/);
  });
});

test('the single-account category uses singular copy', { timeout: 15000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    const { status } = server.snapshot();
    status.accounts = status.accounts.filter((account) => account.id === 'ocean');
    await page.route('**/api/status', (route) => route.fulfill({ json: status }));
    await open(page, server);
    await at(page, 'hosting', 'Hosting and cloud');
    assert.match(await page.locator('main header .lead').first().innerText(), /1 provider, 1 account\./);
  });
});

test('phone Home adds the available dollar balances for a provider', { timeout: 15000 }, async () => {
  await scenario(browser, { viewport: { width: 390, height: 844 } }, async ({ page, server }) => {
    await open(page, server);
    await page.getByRole('button', { name: /DigitalOcean.*\$167\.00 left/ }).waitFor();
  });
});
