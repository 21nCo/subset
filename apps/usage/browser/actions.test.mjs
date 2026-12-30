import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, button, dialog, fits, heading, launchBrowser, open, scenario, sizes } from './browser.mjs';
import { accountButton, banked, detail, remove, rename, settings, setup, startLogin } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const posted = (server, route) => server.requests.filter((request) => request === route).length;
const variable = (page) => page.getByRole('textbox', { name: /^Variable name/ });
const submit = (page) => button(page, 'Check and add');
const message = (page, pattern) => page.getByRole('alert').filter({ hasText: pattern }).first().waitFor({ timeout: 7000 });

async function paste(input, text) {
  // Dispatch the browser's clipboard event without requiring OS clipboard permission.
  return input.evaluate((node, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    // Firefox empties the data of an event a script made.
    if (!event.clipboardData?.getData('text/plain')) Object.defineProperty(event, 'clipboardData', { value: clipboardData });
    return node.dispatchEvent(event);
  }, text);
}

for (const viewport of sizes) test(`${viewport.width}px: a Claude account whose collector was just installed says on its page what to do next`, { timeout: 20000 }, async () => {
  await scenario(browser, { viewport }, async ({ page, server }) => {
    await open(page, server);
    await page.evaluate(() => { location.hash = '/coding/claude-code'; });
    await heading(page, /^Claude/).waitFor();
    const sentence = page.locator('.problem').filter({ hasText: 'Field notes: waiting for Claude Code' }).filter({ hasText: 'Restart it and send one message; the numbers then appear here.' });
    assert.equal(await sentence.count(), 0);
    const panel = await detail(page, 'Claude Field notes');
    await button(panel, 'Install collector').click();
    await button(panel, 'Uninstall').waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '/coding/claude-code'; });
    await sentence.waitFor();
    await fits(page, 'the next step');
  });
});

test('the form says before the button that adding writes into the settings of Claude Code', { timeout: 15000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    await open(page, server);
    await setup(page, /^Claude\b/);
    await button(page, /Another Claude Code folder/).click();
    await page.getByRole('textbox', { name: 'Folder' }).fill('~/.claude-work');
    await page.getByText('Adding the account then writes a status line command into Claude Code’s settings file, so that it passes its numbers to Subset. Your existing status line keeps working.').waitFor();
    assert.equal(await page.getByText(/Subset only reads it/).count(), 0);
    assert.equal(posted(server, 'POST /api/profiles'), 0);
  });
});

test('the dashboard explains why local sign-in history is hidden', { timeout: 15000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    const history = server.snapshot().history;
    await page.route('**/api/history', (route) => route.fulfill({ json: { ...history, localSignInHistoryHidden: true } }));
    await open(page, server);
    await page.getByText('Readings from local sign-ins are hidden while Use local sign-ins is off.').waitFor();
  });
});

test('a failed account removal shows the retained account with its collector off', { timeout: 15000 }, async () => {
  const error = 'The account was not removed. Its collector is off. Turn it on again or remove the account once more.';
  const allowFailure = (url, status, origin) => url === `${origin}/api/profiles/default` && (status === undefined || status === 500);
  await scenario(browser, { allowFailure, allowStatusFailure: true }, async ({ page, server }) => {
    const { profiles } = server.snapshot();
    const profile = profiles.profiles.find(({ id }) => id === 'default');
    await page.route('**/api/profiles', (route) => route.fulfill({ json: profiles }));
    await page.route('**/api/profiles/default', (route) => {
      profile.collector = { ...profile.collector, state: 'not-installed', chained: false };
      return route.fulfill({ status: 500, json: { error } });
    });
    await open(page, server);
    const panel = await detail(page, 'Claude Personal');
    await button(panel, 'Uninstall').waitFor();
    await page.route('**/api/status', (route) => route.fulfill({ status: 503, json: { error: 'Usage readings unavailable.' } }));
    await remove(panel);
    await button(panel, 'Remove account').click();
    await panel.getByRole('alert').filter({ hasText: error }).waitFor();
    await button(panel, 'Install collector').waitFor();
    await page.unroute('**/api/status');
    await page.route('**/api/profiles/default/collector', (route) => {
      profile.collector = { ...profile.collector, state: 'installed' };
      return route.fulfill({ json: profile.collector });
    });
    await button(panel, 'Install collector').click();
    await button(panel, 'Uninstall').waitFor();
    await panel.getByRole('alert').filter({ hasText: error }).waitFor({ state: 'hidden' });
    await panel.press('Escape');
    await accountButton(page, 'Claude Personal').waitFor();
  });
});

test('setup checks a variable and scope before saving, rejects a pasted key, and accepts a second variable', { timeout: 23000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    await open(page, server);
    const initial = server.snapshot().profiles.profiles.length;
    await setup(page, /^OpenRouter/);
    await button(page, 'OPENROUTER_REFUSED_KEY').click();
    await submit(page).click();
    await message(page, /Check the key and restart Subset/);
    assert.equal(posted(server, 'POST /api/profiles/check'), 1);
    assert.equal(posted(server, 'POST /api/profiles'), 0);

    await variable(page).fill('OPENROUTER_MISSING_KEY');
    await submit(page).click();
    await message(page, /_[A-Z]+ isn.t set where Subset runs/);
    assert.equal(posted(server, 'POST /api/profiles/check'), 1);
    const fake = ['test', 'api', 'token'].join('-');
    assert.equal(await paste(variable(page), fake), false);
    await message(page, /Paste only a variable name that is set/);
    assert.equal(await variable(page).inputValue(), '');
    assert.equal(await page.getByText(fake, { exact: true }).count(), 0);
    assert.ok(!(await page.locator('body').innerText()).includes(fake));
    assert.equal(await paste(variable(page), 'OPENROUTER_WAIT_KEY'), false);
    assert.equal(await variable(page).inputValue(), 'OPENROUTER_WAIT_KEY');
    await submit(page).click();
    await message(page, /asked Subset to wait/i);

    await button(page, 'All providers').click();
    await button(page.locator('.plist'), /^Depot/).click();
    await button(page, 'DEPOT_OTHER_PLAN_TOKEN').click();
    await submit(page).click();
    await message(page, /plan doesn.t include access to usage/i);

    await button(page, 'All providers').click();
    await button(page.locator('.plist'), /^Vercel AI Gateway/).click();
    await button(page, 'AI_GATEWAY_PREVIEW_KEY').click();
    const second = page.getByRole('textbox', { name: /^Second variable name/ });
    const id = page.getByRole('textbox', { name: /^Team ID/ });
    await second.fill('AI_GATEWAY_PREVIEW_KEY');
    assert.equal(await submit(page).isEnabled(), false);
    await second.fill('VERCEL_PREVIEW_TOKEN');
    await id.fill('bad/team');
    assert.equal(await submit(page).isEnabled(), false);
    await id.fill('team_wrong');
    await submit(page).click();
    await message(page, /team ID is missing or was not accepted/i);
    await id.fill('team_preview');
    await second.fill('VERCEL_REFUSED_TOKEN');
    await submit(page).click();
    await message(page, /Check the key and restart Subset/);
    assert.equal(server.snapshot().profiles.profiles.length, initial);
    assert.equal(posted(server, 'POST /api/profiles'), 0);

    await second.fill('VERCEL_PREVIEW_TOKEN');
    await page.getByRole('textbox', { name: /^Account name/ }).fill('Gateway example');
    await submit(page).click();
    await heading(page, /^Vercel AI Gateway/).waitFor();
    assert.equal(posted(server, 'POST /api/profiles/check'), 6);
    assert.equal(posted(server, 'POST /api/profiles'), 1);
    const added = server.snapshot().profiles.profiles.find(({ label }) => label === 'Gateway example');
    assert.deepEqual(added?.credentials, { gateway: 'AI_GATEWAY_PREVIEW_KEY', team: 'VERCEL_PREVIEW_TOKEN' });
    assert.equal(added?.scope, 'team_preview');
    await page.reload();
    await heading(page, /^Vercel AI Gateway/).waitFor();
    await page.getByText('Gateway example', { exact: true }).first().waitFor();
  });
});

test('without an account every entry of the menu shows its own page', { timeout: 25000 }, async () => {
  for (const viewport of sizes) await scenario(browser, { set: 'first-run', viewport }, async ({ page, server }) => {
    await open(page, server);
    const go = async (name) => {
      if (viewport.width <= 390) await button(page, 'Menu').click();
      await page.getByRole('navigation', { name: 'App' }).getByRole('button', { name, exact: true }).click();
    };
    const welcome = heading(page, 'See what’s left everywhere you pay for usage');
    for (const [name, sentence] of [['Running out', /^Credits, budgets and quotas appear here once you add an account/], ['Spend', /^What each account spent .* appears here once you add one\.$/],
      ['Accounts', /^Every account you add appears here/]]) {
      await go(name);
      await heading(page, name).waitFor();
      await page.getByText(sentence).waitFor();
      assert.equal(await welcome.count(), 0, name);
      assert.equal(await page.locator('main .picks').count(), 0, name);
      assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1, name);
      await button(page.locator('main'), 'Add account').click();
      await heading(page, 'Add an account').waitFor();
    }
    await go('Home');
    await welcome.waitFor();
    assert.equal(await page.locator('main .picks').getByRole('button').count(), 5);
    await fits(page, 'the welcome');
  });
});

test('first-run consent, rename, pin, remove and clearing both histories survive reload', { timeout: 28000 }, async () => {
  await scenario(browser, { set: 'first-run', viewport: sizes[1], mode: 'dark' }, async ({ page, server }) => {
    await open(page, server);
    const question = page.getByRole('region', { name: 'Local sign-ins' });
    await question.waitFor();
    const disclosure = await question.innerText();
    for (const name of ['Claude Code', 'Factory Droid', 'Cursor', 'Devin', 'Pi', 'OpenCode', 'omp', 'Hermes', 'Antigravity']) assert.ok(disclosure.includes(name), name);
    assert.equal(posted(server, 'GET /api/stored-logins'), 0);
    await button(question, 'Not now').click();
    await question.waitFor({ state: 'hidden' });
    await page.reload();
    await page.getByRole('heading', { name: /See what’s left/ }).waitFor();
    assert.equal(await question.count(), 0);
    assert.deepEqual(server.snapshot().preferences, { localCredentials: false, localCredentialsChosen: true });
    const local = await settings(page, 'Local sign-ins', 390);
    const toggle = local.getByRole('switch', { name: 'Use local sign-ins' });
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith('/api/preferences'));
    await toggle.click();
    await saved;
    await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="Use local sign-ins"]')?.getAttribute('aria-checked') === 'true');
    assert.equal(server.snapshot().preferences.localCredentials, true);
  });
  await scenario(browser, {}, async ({ page, server }) => {
    await open(page, server);
    const item = await detail(page, 'Claude Studio');
    await rename(item);
    await item.getByRole('textbox', { name: /Account name/ }).fill('Working example');
    await button(item, 'Save').click();
    await button(item, 'Rename Working example').waitFor();
    await button(item, 'Pin').click();
    await button(item, 'Unpin').waitFor();
    await page.reload();
    await heading(page, 'Accounts').waitFor();
    await accountButton(page, 'Claude Working example').click();
    const reopened = dialog(page, 'Account');
    await button(reopened, 'Unpin').waitFor();
    await remove(reopened);
    await reopened.getByText(/forgets this account and its history/).waitFor();
    await button(reopened, 'Keep').click();
    assert.equal(posted(server, 'DELETE /api/profiles/studio'), 0);
    await remove(reopened);
    await button(reopened, 'Remove account').click();
    await reopened.waitFor({ state: 'hidden' });
    await page.reload();
    await heading(page, 'Accounts').waitFor();
    assert.equal(await accountButton(page, 'Claude Working example').count(), 0);
    assert.equal(server.snapshot().history.series.studio, undefined);
    const history = await settings(page, 'History', 1440);
    await button(history, 'Clear history…').click();
    const cleared = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().endsWith('/api/history'));
    await button(history, 'Clear history').click();
    await cleared;
    await button(history, 'Clear history…').waitFor();
    assert.equal(posted(server, 'DELETE /api/history'), 1);
    assert.deepEqual(server.snapshot().history.series, {});
    assert.deepEqual(server.snapshot().measures.series, {});
    await page.reload();
    await heading(page, 'Accounts').waitFor();
  });
});

test('sign-in waits, resumes across reload, can be cancelled, fails and can succeed', { timeout: 23000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    await open(page, server);
    await startLogin(page);
    await page.reload();
    await page.getByText('Waiting for ChatGPT sign-in', { exact: true }).waitFor();
    await button(page, 'Cancel').click();
    await page.getByText('Sign-in cancelled.', { exact: true }).waitFor();
    // The notice can lie over the list for its four seconds.
    await page.getByText('Sign-in cancelled.', { exact: true }).waitFor({ state: 'hidden', timeout: 7000 });
    await startLogin(page);
    server.setSignIn('failed');
    await message(page, /Sign-in failed/);
    await button(page, 'Dismiss').click();
    await page.getByText('Sign-in failed', { exact: true }).waitFor({ state: 'hidden' });
    await startLogin(page);
    server.setSignIn('works');
    await page.getByText('ChatGPT account connected.', { exact: true }).waitFor({ timeout: 7000 });
    await at(page, 'accounts', 'Accounts');
    await accountButton(page, 'ChatGPT Browser example').waitFor();
  });
});

test('a confirmed banked reset updates the account while cancelling leaves it alone', { timeout: 11000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    await open(page, server);
    const panel = await banked(page);
    await button(panel, 'Use a reset…').click();
    await button(panel, 'Keep').click();
    assert.equal(posted(server, 'POST /api/profiles/current/reset'), 0);
    await button(panel, 'Use a reset…').click();
    await button(panel, 'Use 1 reset now').click();
    await page.getByText(/Reset used/).first().waitFor();
    assert.equal(server.snapshot().status.accounts.find(({ id }) => id === 'current').resetCredits.availableCount, 1);
  });
});
