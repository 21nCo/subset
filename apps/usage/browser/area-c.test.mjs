import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, button, launchBrowser, open, scenario } from './browser.mjs';

import { detail, rename } from './stories.mjs';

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

test('a merged Pi profile remains manageable without a separate usage status', { timeout: 15000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    const { profiles } = server.snapshot();
    const profile = { id: 'pi-copy', label: 'Pi connection', provider: 'pi', managed: true, current: false, login: 'chatgpt' };
    profiles.profiles.push(profile);
    await page.route('**/api/profiles', (route) => route.fulfill({ json: profiles }));
    await page.route('**/api/profiles/pi-copy', async (route) => {
      if (route.request().method() === 'PATCH') Object.assign(profile, route.request().postDataJSON());
      else if (route.request().method() === 'DELETE') profiles.profiles.pop();
      await route.fulfill({ json: profile });
    });
    await open(page, server);
    const panel = await detail(page, 'ChatGPT Pi connection');
    await panel.getByText('No reading', { exact: true }).first().waitFor();
    await rename(panel);
    await panel.getByRole('textbox', { name: 'Account name' }).fill('Pi renamed');
    await button(panel, 'Save').click();
    await panel.getByRole('button', { name: 'Rename Pi renamed' }).waitFor();
    await button(panel, 'Remove…').click();
    await button(panel, 'Remove account').click();
    await panel.waitFor({ state: 'hidden' });
    assert.equal(profiles.profiles.some(({ id }) => id === 'pi-copy'), false);
  });
});

test('a rename failure is announced next to the name inside the Account dialog', { timeout: 15000 }, async () => {
  const allowFailure = (url, status, origin) => url === `${origin}/api/profiles/router` && (status === undefined || status === 500);
  await scenario(browser, { allowFailure }, async ({ page, server }) => {
    await open(page, server);
    const panel = await detail(page, 'OpenRouter Personal');
    await page.route('**/api/profiles/router', (route) => route.fulfill({
      status: 500, json: { error: 'Could not save this account name.' },
    }));
    await rename(panel);
    const name = panel.getByRole('textbox', { name: 'Account name' });
    await name.fill('A different name');
    await button(panel, 'Save').click();
    await panel.getByRole('alert').filter({ hasText: 'Could not save this account name.' }).waitFor();
    assert.equal(await name.inputValue(), 'A different name');
  });
});
