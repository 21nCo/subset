import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { button, fits, launchBrowser, open, scenario, sizes } from './browser.mjs';
import { detail, setup } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const form = (page) => page.getByRole('form', { name: 'Paste a new key' });
const failsToSave = (url, status) => status === 400 && url.endsWith('/keys') || status === undefined && url.endsWith('/keys');

/** An account whose key was copied out of its variable, with the form for a new key open. */
async function replacing(page, server, name) {
  server.change({ keyStore: { ok: true } });
  await open(page, server);
  const panel = await detail(page, name);
  await button(panel, 'Copy to the Keychain').click();
  await button(panel, 'Replace key').click();
  await form(panel).waitFor();
  return panel;
}

for (const viewport of sizes) test(`the words stay when there is no place for the key after all (${viewport.width})`, { timeout: 20000 }, async () => {
  await scenario(browser, { viewport, allowFailure: failsToSave }, async ({ page, server }) => {
    const panel = await replacing(page, server, 'OpenRouter Personal');
    const field = panel.getByLabel('New OpenRouter key');
    await field.fill('test-key-one');
    server.change({ keyStore: { ok: false, reason: 'unavailable' } });
    await button(panel, 'Check and save').click();
    await panel.getByRole('alert').getByText('This computer has no safe place where Subset can keep a key. The old key is still in use.').waitFor();
    assert.equal(await field.inputValue(), 'test-key-one');
    await fits(page, 'the form with the error');
    await button(panel, 'Cancel').click();
    await form(panel).waitFor({ state: 'detached' });
    assert.equal(await button(panel, 'Replace key').count(), 0);
  });
});

for (const viewport of sizes) test(`the reason stays when a key cannot be copied because there is no place for it (${viewport.width})`, { timeout: 20000 }, async () => {
  await scenario(browser, { viewport, allowFailure: failsToSave }, async ({ page, server }) => {
    server.change({ keyStore: { ok: true } });
    await open(page, server);
    const panel = await detail(page, 'OpenRouter Personal');
    const copy = button(panel, 'Copy to the Keychain');
    await copy.waitFor();
    server.change({ keyStore: { ok: false, reason: 'unavailable' } });
    await copy.click();
    await copy.waitFor({ state: 'detached' });
    await panel.getByRole('alert').getByText('This computer has no safe place where Subset can keep a key.').waitFor();
    await fits(page, 'the account with the reason');
  });
});

for (const viewport of sizes) test(`an account with only a gateway key gets the field for the team ID with its token (${viewport.width})`, { timeout: 25000 }, async () => {
  await scenario(browser, { viewport }, async ({ page, server }) => {
    const panel = await replacing(page, server, 'Vercel AI Gateway Lab');
    const id = panel.getByLabel('Team ID, for budgets');
    const save = button(panel, 'Check and save');
    assert.equal(await id.count(), 0);
    await panel.getByLabel('Vercel access token').fill('test-key-two');
    await panel.getByText('It starts with team_. You find it in the team’s Settings, under General.').waitFor();
    assert.equal(await save.isDisabled(), true);
    await id.fill('studio');
    await panel.getByText('Check the ID.', { exact: true }).waitFor();
    assert.equal(await save.isDisabled(), true);
    await id.fill('team_wrong');
    await page.setViewportSize({ ...viewport, height: 120 });
    await save.evaluate((button) => button.scrollIntoView({ block: 'center' }));
    const idInView = () => id.evaluate((field) => {
      const { top, bottom } = field.getBoundingClientRect();
      const dialog = field.closest('dialog').getBoundingClientRect();
      return top >= dialog.top && bottom <= dialog.bottom;
    });
    assert.equal(await idInView(), false, 'The Team ID is out of view before submission');
    await save.click();
    await panel.getByText(/doesn’t know this ID/).waitFor();
    await panel.getByText('Vercel doesn’t know this ID, or it doesn’t belong to this token. Check it.').waitFor();
    await id.and(page.locator(':focus')).waitFor();
    assert.equal(await idInView(), true, 'Focus brings the Team ID back into view');
    await page.setViewportSize(viewport);
    assert.equal(await id.getAttribute('aria-invalid'), 'true');
    assert.equal(server.snapshot().profiles.profiles.find((item) => item.id === 'gateway-lab').scope, undefined);
    await id.fill('team_example');
    assert.equal(await panel.getByText(/doesn’t know this ID/).count(), 0);
    await fits(page, 'the form with the team ID');
    await save.click();
    await form(panel).waitFor({ state: 'detached' });
    const saved = server.snapshot().profiles.profiles.find((item) => item.id === 'gateway-lab');
    assert.deepEqual([saved.scope, Object.keys(saved.storedKeys).sort()], ['team_example', ['gateway', 'team']]);
    // It has its ID now, so another token needs none.
    await button(panel, 'Replace key').click();
    await panel.getByLabel('Vercel access token').fill('test-key-three');
    assert.equal(await id.count(), 0);
    assert.equal(await save.isDisabled(), false);
  });
});

test('with a variable Key is not the chosen way, and choosing it brings its field back', { timeout: 20000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    server.change({ keyStore: { ok: true } });
    await open(page, server);
    await setup(page, /^Amp\b/);
    const key = page.getByRole('radio', { name: 'Key', exact: true });
    const signIn = page.getByRole('radio', { name: 'Local sign-in', exact: true });
    assert.equal(await key.isChecked(), true);
    for (let round = 0; round < 2; round++) {
      await button(page, 'Advanced: use a variable').click();
      await page.getByLabel('Variable name').waitFor();
      assert.deepEqual([await key.isChecked(), await signIn.isChecked()], [false, false]);
      await key.click();
      await page.getByLabel('Amp token').waitFor();
      assert.equal(await key.isChecked(), true);
      assert.equal(await page.getByLabel('Variable name').count(), 0);
    }
  });
});
