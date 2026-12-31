import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, button, fits, launchBrowser, open, scenario, sizes } from './browser.mjs';
import { settings } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const offer = (page) => page.getByRole('region', { name: 'Start when you log in' });
const toggle = (panel) => panel.getByRole('switch', { name: 'Start when you log in' });
const loginStart = { supported: true, on: false, offer: true };

test('the offer comes on a page with accounts, not while adding one, and either answer ends it', { timeout: 30000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    server.change({ loginStart });
    await open(page, server);
    await offer(page).getByText('Start Subset Usage when you log in?').waitFor();
    await at(page, 'add/any', 'Add an account');
    assert.equal(await offer(page).count(), 0);
    await at(page, '', 'Home');
    await button(offer(page), 'Start when I log in').click();
    await page.getByText('Subset Usage starts when you log in.', { exact: true }).waitFor();
    assert.equal(await offer(page).count(), 0);
    assert.equal(await toggle(await settings(page, 'Refresh', 1440)).getAttribute('aria-checked'), 'true');
  });
  await scenario(browser, { viewport: sizes[1], mode: 'dark' }, async ({ page, server }) => {
    server.change({ loginStart });
    await open(page, server);
    await fits(page, 'the offer');
    await button(offer(page), 'No thanks').click();
    await offer(page).waitFor({ state: 'detached' });
    await page.reload();
    await page.getByRole('heading', { name: 'Spend this period' }).waitFor();
    assert.equal(await offer(page).count(), 0);
  });
});

test('no offer without an account', { timeout: 15000 }, async () => {
  await scenario(browser, { set: 'first-run' }, async ({ page, server }) => {
    server.change({ loginStart });
    await open(page, server);
    await button(page, 'Not now').click();
    await page.getByText('Local sign-ins turned off.').waitFor();
    assert.equal(await offer(page).count(), 0);
  });
});

test('Settings, Refresh: off, on, variables, and the ways it cannot start', { timeout: 40000 }, async () => {
  await scenario(browser, { set: 'hide-three', viewport: sizes[1] }, async ({ page, server }) => {
    server.change({ keyStore: { ok: true } });
    await open(page, server);
    const panel = await settings(page, 'Refresh', 390);
    await panel.getByText('Subset Usage stops when its terminal closes or the Mac restarts. Then run subset-usage in the terminal. It starts and opens in your default browser.').waitFor();
    await toggle(panel).click();
    await panel.getByText('Subset Usage runs in the background on this Mac, also after a restart. Turn this off and it won’t start at your next login.').waitFor();
    await panel.getByText(/read their keys from variables\. Subset can’t see variables when it starts by itself, so copy those keys to your Mac’s Keychain\./).waitFor();
    await fits(page, 'the keys in variables');
    await button(panel, 'Copy 2 keys').click();
    await page.getByText('2 keys copied.', { exact: true }).waitFor();
    assert.equal(await panel.getByText(/from variables/).count(), 0);
  });
  for (const [reason, words, disabled] of [['npx', /^Install Subset Usage first with/, true],
    ['moved', 'It no longer starts, because Subset Usage moved. Turn it on again.', false]]) {
    await scenario(browser, {}, async ({ page, server }) => {
      server.change({ loginStart: { supported: true, on: false, reason, offer: false } });
      await open(page, server);
      const panel = await settings(page, 'Refresh', 1440);
      await panel.getByText(words).waitFor();
      assert.equal(await toggle(panel).isDisabled(), disabled);
    });
  }
  await scenario(browser, {}, async ({ page, server }) => {
    server.change({ loginStart: { supported: false, on: false, reason: 'platform', offer: false } });
    await open(page, server);
    assert.equal(await toggle(await settings(page, 'Refresh', 1440)).count(), 0);
  });
});

test('a service that stopped keeps its last values until it answers again', { timeout: 20000 }, async () => {
  await scenario(browser, { allowFailure: (url, status) => status === undefined && url.includes('/api/') }, async ({ page, server }) => {
    await open(page, server);
    await page.route('**/api/**', (route) => route.abort());
    await button(page, 'Refresh').click();
    const box = page.getByRole('alert').filter({ hasText: 'Subset Usage has stopped' });
    await box.getByText('These are the last values it read. Run subset-usage in the terminal to start it again in your default browser.').waitFor();
    assert.equal(await page.getByRole('alert').count(), 1);
    await page.getByRole('heading', { name: 'Spend this period' }).waitFor();
    await page.unroute('**/api/**');
    await button(box, 'Try again').click();
    await box.waitFor({ state: 'detached' });
  });
});

test('a locked Keychain is said once, above the page', { timeout: 20000 }, async () => {
  await scenario(browser, { viewport: sizes[1] }, async ({ page, server }) => {
    server.change({ keyStore: { ok: false, reason: 'locked' } });
    server.lockKey('router');
    await open(page, server);
    const box = page.getByRole('alert').filter({ hasText: 'Your Mac’s Keychain is locked' });
    await box.getByText('1 account can’t be read until it is open. If a window of your Mac is still waiting, answer or close it first. Then try again, and enter your Mac password when it asks.').waitFor();
    await button(box, 'Try again').click();
    await fits(page, 'the locked Keychain');
  });
});
