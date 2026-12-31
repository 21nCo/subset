import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, launchBrowser, open, scenario, sizes } from './browser.mjs';
import { accountButton, detail, pages } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const text = (root, name) => root.getByText(name, { exact: typeof name === 'string' }).first();
const omission = '2 accounts are not shown.';

for (const [viewport, mode] of [[sizes[0], 'light'], [sizes[1], 'dark']]) {
  test(`${viewport.width}px ${mode}: account states and omission counts`, { timeout: 35000 }, async () => {
    await scenario(browser, { set: 'states', viewport, mode }, async ({ page, server }) => {
      await open(page, server);
      await text(page, omission).waitFor();
      assert.equal(await page.getByText(omission, { exact: true }).count(), 1);
      await text(page, /1 hidden account not counted/).waitFor();
      for (const [, path, name] of pages.filter(([, path]) => path !== 'accounts')) {
        await at(page, path, name);
        assert.equal(await page.getByText('Unlisted workspace', { exact: true }).count(), 0, path);
        assert.equal(await page.getByText(omission, { exact: true }).count(), 1, path);
      }
      await at(page, 'saas/manus', /^Manus/);
      assert.equal(await page.getByText('Unlisted workspace', { exact: true }).count(), 0);
      await at(page, 'accounts', 'Accounts');
      const accounts = page.getByRole('region', { name: 'Accounts' });
      await text(accounts, 'Unlisted workspace').waitFor();
      for (const label of ['Up to date', 'Older values', 'Partly read', 'Waiting', 'Blocked', 'Key missing', 'Key refused',
        'Key not allowed', 'ID not found', 'Needs another plan', 'No answer', 'Needs a newer Subset']) await text(accounts, label).waitFor();
      for (const [name, reason] of [['xAI provider down', /provider is unavailable/i], ['xAI timeout', /didn.t answer in time/i],
        ['xAI bad answer', /couldn.t read the answer/i]]) {
        const panel = await detail(page, name);
        await text(panel, reason).waitFor();
        await page.keyboard.press('Escape');
      }
      await at(page, 'hosting', 'Hosting and cloud');
      const billed = page.locator('#account-hosting');
      await billed.locator('time').waitFor();
      assert.doesNotMatch(await billed.innerText(), /Older values/);
      assert.equal(await billed.locator('time.stale').count(), 0);
      const refused = page.locator('#account-refused');
      await text(refused, /Key refused/).waitFor();
      assert.doesNotMatch(await refused.innerText(), /Up to date/);
      const retained = await detail(page, 'Vercel Personal');
      await text(retained, '$7.70').waitFor();
      await text(retained, /Next try 12:05 PM/).waitFor();
      await text(retained, /Values from Dec 16/).waitFor();
      await page.keyboard.press('Escape');
      await at(page, 'ai', 'AI platforms');
      const waiting = await detail(page, 'xAI Studio');
      await text(waiting, /Next try tomorrow, 12:00 PM/).waitFor();
      await page.keyboard.press('Escape');
      await at(page, 'saas', 'Other SaaS');
      const newer = page.locator('#account-future');
      assert.match((await newer.innerText()).trim(), /^New service\s+Needs a newer Subset$/);
      assert.equal(await newer.getByRole('button').count(), 0);
      await text(page, 'Gamma').waitFor();
    });
  });
}

const gaps = [
  ['ai', 'AI platforms', 'no-days', 'OpenRouter First day', 'No completed day yet'],
  ['hosting', 'Hosting and cloud', 'no-charges', 'Vercel Lab', 'No charges yet'],
  ['sandbox', 'Sandboxes and CI', 'no-bill', 'Depot Northwind', 'No open bill yet'],
  ['sandbox', 'Sandboxes and CI', 'unlimited', 'boat.dev Studio', 'Unlimited account, no wallet'],
  ['sandbox', 'Sandboxes and CI', 'lab', 'Instabox Lab', 'No limit set'],
];

test('no-figure wording, OpenRouter columns, parts, currency, budget cut and run-out estimates', { timeout: 35000 }, async () => {
  await scenario(browser, { set: 'states' }, async ({ page, server }) => {
    await open(page, server);
    for (const [path, title, id, name, sentence] of gaps) {
      await at(page, path, title);
      const card = page.locator(`#account-${id}`);
      await text(card, sentence).waitFor();
      assert.doesNotMatch(await card.innerText(), /Partly read|No answer|Blocked/);
      await at(page, 'accounts', 'Accounts');
      await text(accountButton(page, name), 'Up to date').waitFor();
      const panel = await detail(page, name);
      const message = panel.locator('.m').filter({ has: page.getByText(sentence, { exact: true }) });
      await message.first().waitFor();
      assert.doesNotMatch(await message.first().innerText(), /\b0\b|\$0/);
      assert.equal(await message.locator('.meter').count(), 0);
      await page.keyboard.press('Escape');
    }
    await at(page, 'ai', 'AI platforms');
    for (const [id, credit, spend] of [['router', '$9.60', '$88.10'], ['router-team', '$240.00', '$170.00']]) {
      const card = page.locator(`#account-${id}`);
      for (const figure of [credit, spend, 'Workspace budget']) await text(card, figure).waitFor();
    }
    const budgets = await detail(page, 'Vercel AI Gateway Studio');
    await text(budgets, /5 measures left out/).waitFor();
    assert.equal(await budgets.getByText(/5 measures left out/).count(), 1);
    await page.keyboard.press('Escape');
    const blocked = await detail(page, 'boat.dev Personal');
    for (const word of [/Blocked/, '$3.10 owed', '$79.20', 'Machine hours']) await text(blocked, word).waitFor();
    await page.keyboard.press('Escape');
    await at(page, 'hosting', 'Hosting and cloud');
    const currency = page.locator('#account-currency');
    await text(currency, /in another currency/i).waitFor();
    assert.doesNotMatch(await currency.innerText(), /\$\d/);
    await at(page, 'runs-out', 'Running out');
    const estimates = page.locator('.runway .what').filter({ hasText: /estimate/i });
    assert.ok(await estimates.count());
    for (const row of await estimates.all()) assert.match(await row.locator('..').innerText(), /OpenRouter (?:Personal|Studio)/);
    assert.doesNotMatch(await page.locator('.runway').innerText(), /Grant|Amount due|Unlisted workspace/);
    await at(page, 'spend', 'Spend');
    await text(page, '$820.90').waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /Amount due|Unlisted workspace/);
    await text(page, /each in its own billing period|periods differ|different billing periods/i).waitFor();
    await page.getByRole('button').filter({ hasText: /Vercel Personal.*\$7\.70 from before the key stopped working/ }).waitFor();
    const uncounted = page.getByRole('button').filter({ hasText: /DigitalOcean Studio.*No period given/ });
    await uncounted.waitFor();
  });
});

test('the other measure explanations are readable on the accounts that report them', { timeout: 15000 }, async () => {
  await scenario(browser, { set: 'states' }, async ({ page, server }) => {
    await open(page, server);
    for (const [name, words] of [
      ['OpenRouter Personal', ['Worked out by Subset', 'Reported', 'Grant']],
      ['OpenRouter Lab', ['Not allowed for this key', 'None set']],
      ['OpenRouter First day', ['Needs an ID']],
      ['Vercel AI Gateway Lab', ['Needs a second key', 'Could not be read']],
      ['Depot Northwind', ['Needs another plan']],
      ['Gamma Lab', ['Unknown']],
      ['Gamma Studio', ['Not offered by this provider']],
    ]) {
      const panel = await detail(page, name);
      for (const word of words) await text(panel, new RegExp(word, 'i')).waitFor();
      await page.keyboard.press('Escape');
    }
  });
});

test('omission line is absent for an ordinary response and counts the display cap', { timeout: 12000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    await open(page, server);
    assert.equal(await page.getByText(/accounts? (?:are|is) not shown/).count(), 0);
  });
  await scenario(browser, { set: 'limits' }, async ({ page, server }) => {
    await open(page, server);
    await text(page, omission).waitFor();
    assert.equal(await page.getByText('Account over the display limit').count(), 0);
  });
});

test('Home and the page of the provider say the same about a half used quota that runs out before its reset', { timeout: 35000 }, async () => {
  await scenario(browser, { set: 'states' }, async ({ page, server }) => {
    await page.route('**/api/status*', async (route) => {
      const response = await route.fetch(); const body = await response.json();
      const account = body.accounts.find((item) => item.id === 'current');
      account.windows = [{ ...account.windows[0], durationMinutes: 7 * 1440, usedPercent: 50, remainingPercent: 50,
        resetsAt: new Date(Date.parse(body.generatedAt ?? account.observedAt) + 5 * 86_400_000).toISOString() }];
      await route.fulfill({ response, json: { ...body, accounts: [account] } });
    });
    await open(page, server);
    const card = page.locator('section.card', { has: page.getByRole('heading', { name: 'Close to the limit' }) });
    await card.getByText(/Runs out in \d/).waitFor();
    assert.equal(await page.getByText('Every budget and quota has room.').count(), 0);
    const words = (await card.getByText(/Runs out in \d/).first().innerText()).trim();
    assert.match(await card.locator('.which').first().innerText(), /^Runs out in \S+(?: \S+)? · \S/, 'A space on both sides of the dot');
    await at(page, 'runs-out', 'Running out');
    await text(page, words).waitFor();
    assert.equal(await page.getByText('All have room').count(), 1, 'Only the budgets');
    const figure = page.locator('.figures > div', { hasText: 'Quotas over 85%' });
    assert.equal((await figure.innerText()).trim(), 'Quotas over 85%\n0\n1 runs out before the reset');
    assert.equal(await figure.locator('.hot').count(), 0, 'None is over 85%, so the 0 is no warning');
    await at(page, 'coding/codex-chatgpt', /ChatGPT/);
    await text(page, new RegExp(words.replace('Runs out', '(Runs o|O)ut'))).waitFor();
  });
  // One quota is nearly full and another one runs out early: the figure says both.
  await scenario(browser, { set: 'states' }, async ({ page, server }) => {
    await page.route('**/api/status*', async (route) => {
      const response = await route.fetch(); const body = await response.json();
      const account = body.accounts.find((item) => item.id === 'current'); const now = Date.parse(body.generatedAt ?? account.observedAt);
      const week = { ...account.windows[0], durationMinutes: 7 * 1440, usedPercent: 50, remainingPercent: 50, resetsAt: new Date(now + 5 * 86_400_000).toISOString() };
      account.windows = [week, { ...week, limitId: 'short', durationMinutes: 300, usedPercent: 95, remainingPercent: 5, resetsAt: new Date(now + 2 * 3_600_000).toISOString() }];
      await route.fulfill({ response, json: { ...body, accounts: [account] } });
    });
    await open(page, server);
    await page.locator('section.card', { has: page.getByRole('heading', { name: 'Close to the limit' }) }).getByText(/Runs out in \d/).first().waitFor();
    await at(page, 'runs-out', 'Running out');
    await text(page, /^Fullest: .+\. 1 more runs out before the reset$/).waitFor();
    assert.match(await page.locator('.figures > div', { hasText: 'Quotas over 85%' }).innerText(), /\n1\n/);
  });
});
