import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { namedControls } from './accessibility.mjs';
import { button, fits, heading, launchBrowser, open, scenario, sizes } from './browser.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
/** Without a session every call is refused, and a browser says so in its console. */
const allowFailure = (url, status) => url.includes('/api/') && (status === undefined || [401, 404, 409, 429].includes(status));
const text = (page, words) => page.getByText(words, { exact: true });
const code = (page) => page.locator('.code > [aria-hidden]');

for (const [viewport, mode] of [[sizes[0], 'light'], [sizes[1], 'dark']]) {
  test(`${viewport.width}px ${mode}: a browser asks and goes on at its address`, { timeout: 25000 }, async () => {
    await scenario(browser, { viewport, mode, allowFailure }, async ({ page, server }) => {
      await page.goto(`${server.origin}/#/coding`);
      await heading(page, 'Chrome isn’t allowed yet').waitFor();
      await text(page, 'Your Mac asks whether you want that. Choose Allow there, and Chrome can show and change your accounts.').waitFor();
      // The name, one sentence and the button. A command would open another browser, and there is nothing to remove yet.
      assert.equal((await page.locator('.card').innerText()).replace(/\s+/g, ' ').trim(), 'Subset Usage Chrome isn’t allowed yet Your Mac asks whether you want that. Choose Allow there, and Chrome can show and change your accounts. Use this browser');
      assert.doesNotMatch(await page.locator('body').innerText(), /account[s]? \d|\d accounts|OpenRouter|Claude/);
      await fits(page, 'the question');
      await namedControls(page.locator('body'));
      await button(page, 'Use this browser').click();
      await heading(page, 'Choose Allow on your Mac').waitFor();
      assert.match(await code(page).innerText(), /^\d{4}$/);
      await fits(page, 'the waiting page');
      const number = await code(page).innerText();
      await Promise.all([page.waitForResponse((response) => response.url().endsWith('/show')), button(page, 'Show the window again').click()]);
      assert.equal(server.windows(), 2);
      assert.equal(await code(page).innerText(), number);
      server.answerWindow('yes');
      await heading(page, 'AI coding passes').waitFor();
      await text(page, 'Chrome can open Subset Usage from now on.').waitFor();
      assert.match(page.url(), /#\/coding$/);
      await page.reload();
      await heading(page, 'AI coding passes').waitFor();
    });
  });
}

test('refused, late, no window, a pause after three times, and Cancel', { timeout: 30000 }, async () => {
  await scenario(browser, { viewport: sizes[1], allowFailure }, async ({ page, server }) => {
    await page.goto(server.origin);
    const ask = async (name, answer) => {
      await button(page, name).click();
      await code(page).waitFor();
      server.answerWindow(answer);
    };
    await button(page, 'Use this browser').click();
    await button(page, 'Cancel').click();
    await heading(page, 'Chrome isn’t allowed yet').waitFor();
    await ask('Use this browser', 'no');
    await heading(page, 'This browser wasn’t allowed').waitFor();
    await text(page, 'Don’t Allow was chosen on your Mac. To use this browser after all, ask again.').waitFor();
    await ask('Ask again', 'late');
    await heading(page, 'Nobody answered on your Mac').waitFor();
    await ask('Ask again', 'no');
    await heading(page, 'This browser wasn’t allowed').waitFor();
    await button(page, 'Ask again').click();
    await heading(page, 'This browser wasn’t allowed three times').waitFor();
    await text(page, 'You can ask again in ten minutes.').waitFor();
    assert.equal(await page.getByRole('button').count(), 0);
    await fits(page, 'the pause');
  });
  await scenario(browser, { allowFailure }, async ({ page, server }) => {
    server.change({ platform: 'linux', browser: null, lasting: false });
    await page.goto(server.origin);
    await heading(page, 'This browser isn’t allowed yet').waitFor();
    await text(page, 'Your computer asks whether you want that. Choose Allow there, and this browser can show and change your accounts.').waitFor();
    await button(page, 'Use this browser').click();
    await heading(page, 'Choose Allow on your computer').waitFor();
    server.answerWindow('unavailable');
    await heading(page, 'Your computer can’t show a window now').waitFor();
    await page.getByText('Run subset-usage serve --no-open and open the link it prints in this browser.').waitFor();
    await open(page, server);
  });
});

test('a page of a newer installation says that the older program still runs, and works once that is new', { timeout: 25000 }, async () => {
  await scenario(browser, { viewport: sizes[1], allowFailure }, async ({ page, server }) => {
    server.change({ installed: '0.5.0', version: null });
    await page.goto(server.openingUrl());
    await heading(page, 'An older version is still running').waitFor();
    await text(page, 'Subset Usage was updated, but the program from before the update still runs. Stop it with Ctrl-C in its window, then start it again.').waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /OpenRouter|Claude|Add account/);
    await fits(page, 'the older program');
    server.change({ version: '0.4.9' });
    await button(page, 'Try again').click();
    await heading(page, 'Another version is still running').waitFor();
    server.change({ version: '0.5.0' });
    await button(page, 'Try again').click();
    await heading(page, 'Home').waitFor();
  });
});

test('a second browser waits in line, and too many are sent away', { timeout: 20000 }, async () => {
  await scenario(browser, { allowFailure }, async ({ page, server }) => {
    server.askElsewhere();
    await page.goto(server.origin);
    await button(page, 'Use this browser').click();
    await heading(page, 'Another browser is waiting for an answer').waitFor();
    await text(page, 'Answer the window on your Mac first. Yours opens after that.').waitFor();
    server.answerWindow('no');
    await heading(page, 'Choose Allow on your Mac').waitFor();
    // The others ask only after this one has left the line.
    await Promise.all([page.waitForResponse((response) => response.request().method() === 'DELETE'), button(page, 'Cancel').click()]);
    for (let count = 0; count < 4; count++) server.askElsewhere();
    await button(page, 'Use this browser').click();
    await heading(page, 'Too many browsers are waiting').waitFor();
  });
});

test('a browser that was removed loses the accounts of an open page', { timeout: 20000 }, async () => {
  await scenario(browser, { allowFailure }, async ({ page, server }) => {
    await open(page, server);
    await server.removeBrowsers();
    await button(page, 'Refresh').click();
    await heading(page, 'Chrome isn’t allowed yet').waitFor();
    const left = await page.locator('body').innerText();
    for (const name of ['OpenRouter', 'Claude', 'Studio', 'Spend']) assert.ok(!left.includes(name), name);
    await open(page, server);
  });
});
