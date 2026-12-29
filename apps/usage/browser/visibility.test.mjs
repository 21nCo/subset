import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { keyClick } from './accessibility.mjs';
import { at, button, dialog, fits, heading, launchBrowser, open, openAgent, scenario, settled, sizes } from './browser.mjs';
import { accountButton, detail, settings } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

const count = '1 hidden account not counted';
const personal = /^OpenRouter Personal(?: |$)(?!copy)/;
const active = (page) => page.evaluate(() => document.activeElement.textContent.trim());

for (const viewport of sizes) {
  test(`${viewport.width}px: hide, undo, show and confirm removal with the keyboard`, { timeout: 45000 }, async () => {
    await scenario(browser, { viewport, set: 'hide-three' }, async ({ page, server }) => {
      await open(page, server);
      await at(page, 'accounts', 'Accounts');
      await keyClick(page, accountButton(page, 'OpenRouter Personal'));
      const panel = dialog(page, 'Account');
      assert.equal(await panel.locator('header').getByRole('button').count(), 4);
      await keyClick(page, button(panel, 'Unpin'));
      await button(panel, 'Pin').waitFor();
      assert.equal(await button(panel, 'Pin').evaluate((element) => element === document.activeElement), true);
      await keyClick(page, button(panel, 'Pin'));
      await button(panel, 'Unpin').waitFor();
      await keyClick(page, button(panel, 'Hide'));
      await panel.waitFor({ state: 'hidden' });
      const undo = button(page, 'Undo');
      await undo.waitFor();
      assert.equal(await active(page), 'Undo');
      await page.keyboard.press('Enter');
      await undo.waitFor({ state: 'hidden' });
      assert.equal(await active(page), 'Accounts');
      await keyClick(page, accountButton(page, 'OpenRouter Personal'));
      await keyClick(page, button(panel, 'Hide'));
      const hidden = button(page, /^Hidden/);
      await keyClick(page, hidden);
      assert.equal(await page.getByRole('region', { name: 'Accounts' }).locator('li').count(), 1);
      await keyClick(page, button(page, 'Show OpenRouter Personal'));
      await hidden.waitFor({ state: 'hidden' });
      assert.match(await active(page), personal);
      await keyClick(page, accountButton(page, 'OpenRouter Personal'));
      await keyClick(page, button(panel, 'Remove'));
      assert.equal(await active(page), 'Keep');
      await page.keyboard.press('Enter');
      assert.equal(await button(panel, 'Remove').evaluate((element) => element === document.activeElement), true);
      await page.keyboard.press('Enter');
      await keyClick(page, button(panel, 'Remove account'));
      await panel.waitFor({ state: 'hidden' });
      assert.equal(await active(page), 'Accounts');
      assert.ok(server.requests.includes('DELETE /api/profiles/router'));
    });
  });
}

test('hidden account is absent from totals and chips while its duplicate counts in a fresh browser and in the agent', { timeout: 45000 }, async () => {
  await scenario(browser, { set: 'hide-three' }, async ({ page, server }) => {
    await open(page, server);
    const spend = page.locator('.spend .big');
    const beforeHide = await spend.innerText();
    const panel = await detail(page, 'OpenRouter Personal');
    await button(panel, 'Hide').click();
    await panel.waitFor({ state: 'hidden' });
    await at(page, '', 'Home');
    await button(page, count).waitFor();
    assert.equal(await spend.innerText(), beforeHide);
    const chips = page.getByRole('toolbar', { name: 'Filter by provider' });
    assert.equal(await button(chips, /^Pinned/).count(), 0);
    await button(chips, 'All 2').waitFor();
    for (const [path, name] of [['ai', 'AI platforms'], ['ai/openrouter', /^OpenRouter/], ['runs-out', 'Running out'], ['spend', 'Spend']]) {
      await at(page, path, name);
      await button(page, count).waitFor();
      assert.equal(await page.getByRole('main').getByRole('button', { name: personal }).count(), 0, path);
    }
    await button(page, count).click();
    await heading(page, 'Accounts').waitFor();
    assert.equal(await page.locator('li.away').count(), 1);
    const fresh = await browser.newPage();
    try {
      await fresh.route('**/*', (route) => new URL(route.request().url()).origin === server.origin ? route.continue() : route.abort());
      await open(fresh, server);
      await button(fresh, count).waitFor();
      const agent = await openAgent(fresh, server, 'light');
      await agent.getByText(count, { exact: true }).waitFor();
      assert.equal(await button(agent, count).count(), 0);
      assert.equal(await button(agent, personal).count(), 0);
      assert.equal(await agent.locator('.spend .big').innerText(), beforeHide);
    } finally { await fresh.close(); }
  });
});

test('an unsuccessful hide leaves the dialog and account in place', { timeout: 20000 }, async () => {
  await scenario(browser, { set: 'hide-three', allowFailure: (url) => url.endsWith('/api/profiles/router') }, async ({ page, server }) => {
    await open(page, server);
    const panel = await detail(page, 'OpenRouter Personal');
    await page.route('**/api/profiles/router', (route) => route.fulfill({ status: 400, json: { error: 'Could not hide this account.' } }));
    await keyClick(page, button(panel, 'Hide'));
    await panel.getByRole('alert').getByText('Could not hide this account.').waitFor();
    assert.equal(await button(panel, 'Hide').evaluate((element) => element === document.activeElement), true);
    assert.equal(await panel.getByText('Hidden everywhere', { exact: false }).count(), 0);
    await button(panel, 'Close').click();
    await at(page, '', 'Home');
    assert.equal(await button(page, count).count(), 0);
    assert.equal(server.snapshot().status.accounts.find(({ id }) => id === 'router').hidden, undefined);
  });
});

test('Compact reduces spacing across the dashboard and account window without changing text or colour', { timeout: 45000 }, async () => {
  await scenario(browser, { viewport: sizes[1], mode: 'dark' }, async ({ page, server }) => {
    await open(page, server);
    const read = async (root) => root.evaluate((element) => {
      const css = getComputedStyle(element);
      return [css.fontSize, css.color, css.backgroundColor, css.gap, css.getPropertyValue('--ui-space-4').trim()];
    });
    const surfaces = [['', 'Home'], ['coding', 'AI coding passes'], ['accounts', 'Accounts'], ['spend', 'Spend'], ['runs-out', 'Running out'], ['ai/openrouter', /^OpenRouter/]];
    const sample = async () => {
      const result = [];
      for (const [path, name] of surfaces) {
        await at(page, path, name);
        await settled(page);
        await fits(page, path);
        result.push(await read(page.locator('main')));
      }
      const account = await detail(page, 'OpenRouter Personal');
      await fits(page, 'Account dialog');
      result.push(await read(account.locator('.detail')));
      await button(account, 'Close').click();
      await account.waitFor({ state: 'hidden' });
      return result;
    };
    const comfortable = await sample();
    const appearance = await settings(page, 'Appearance', 390);
    await appearance.getByRole('radio', { name: 'Compact' }).check();
    await button(appearance, 'Close').click();
    await appearance.waitFor({ state: 'hidden' });
    const compact = await sample();
    for (let index = 0; index < compact.length; index++) {
      assert.deepEqual(compact[index].slice(0, 3), comfortable[index].slice(0, 3));
      assert.ok(parseFloat(compact[index][3]) < parseFloat(comfortable[index][3]));
      assert.notEqual(compact[index][4], comfortable[index][4]);
    }
    await page.reload();
    await heading(page, 'Accounts').waitFor();
    assert.equal(await page.locator('.density').getAttribute('data-ui-density'), 'compact');
  });
});
