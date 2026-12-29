import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { at, button, chartsDrawn, dialog, fits, launchBrowser, modes, scenario, settled, sizes } from './browser.mjs';
import { accountButton, coding, detail, remove, show, surfaces } from './stories.mjs';

const [folder, pattern] = process.argv.slice(2);
if (!folder) throw new Error('Usage: node apps/usage/browser/shots.mjs <output folder> [name regex]');
const output = resolve(folder);
const select = new RegExp(pattern ?? '');
await mkdir(output, { recursive: true });
// Every picture has the accounts, the size and the framing of its signed-off counterpart.
const agentSizes = [{ width: 1000, height: 1000 }, { width: 390, height: 844 }];
/** Opens an account where the signed-off picture has it open: over Home, or over Accounts on a phone. */
const over = (service, name) => async ({ page, width }) => {
  if (width < 640) { await at(page, 'accounts', 'Accounts'); await accountButton(page, `${service} ${name}`).click(); }
  else await button(page.getByRole('article').filter({ has: button(page.locator('h3'), service) }), new RegExp(`^${name}`)).first().click();
  await dialog(page, 'Account').waitFor();
};
const same = {
  '18-details-limits': over('Claude', 'Personal'), '19-details-money': over('OpenRouter', 'Personal'), '20-details-blocked': over('boat.dev', 'Personal'),
  '22-details-collector': async ({ page }) => {
    await coding(page);
    await button(page.locator('#account-field'), /^Details of/).click();
    await dialog(page, 'Account').waitFor();
  },
  '23-details-remove': async (session) => { await over('OpenRouter', 'Personal')(session); await remove(dialog(session.page, 'Account')); },
  '47-agent-provider': async ({ root }) => {
    await button(root.locator('section'), /^OpenRouter Studio/).first().click();
    await dialog(root, 'Account').waitFor();
  },
};
const hide = async (page, name) => {
  const panel = await detail(page, name);
  await button(panel, 'Hide').click();
  await panel.waitFor({ state: 'hidden' });
  await button(page, 'Undo').waitFor();
};
const hideTwo = async (page) => {
  await hide(page, 'DigitalOcean Studio');
  await hide(page, 'OpenRouter Studio');
};
const compact = { storage: { look: '{"density":"compact"}' } };
const added = [
  ['60-hide-message', async ({ page }) => { await hide(page, 'DigitalOcean Studio'); await at(page, '', 'Home'); }],
  ['61-hidden-home', async ({ page }) => { await hideTwo(page); await at(page, '', 'Home'); }],
  ['62-hidden-accounts', async ({ page }) => { await hideTwo(page); await page.locator('footer').scrollIntoViewIfNeeded(); }],
  ['63-hidden-spend', async ({ page }) => { await hideTwo(page); await at(page, 'spend', 'Spend'); }],
  ['64-hidden-window', async ({ page }) => {
    await hide(page, 'DigitalOcean Studio');
    const row = accountButton(page, 'DigitalOcean Studio');
    await row.click();
    await dialog(page, 'Account').waitFor();
  }],
  ['65-hidden-provider', async ({ page }) => {
    for (const name of ['Railway Studio', 'Railway Personal', 'Railway Northwind']) await hide(page, name);
    await at(page, 'hosting/railway', 'Railway');
  }],
  ['66-hidden-all', async ({ page }) => {
    await hide(page, 'Manus Studio');
    await at(page, '', 'Home');
  }, { set: 'hide-all-shot' }],
  ['70-compact-home', undefined, compact],
  ['71-compact-coding', ({ page }) => coding(page), compact],
  ['72-compact-accounts', ({ page }) => at(page, 'accounts', 'Accounts'), compact],
  ['73-compact-spend', ({ page }) => at(page, 'spend', 'Spend'), compact],
  ['74-compact-running-out', ({ page }) => at(page, 'runs-out', 'Running out'), compact],
  ['75-compact-provider', ({ page }) => at(page, 'coding/claude-code', /^Claude/), compact],
  ['76-compact-window', over('Claude', 'Personal'), compact],
  ['77-hidden-agent-view', undefined, { agent: true, set: 'hidden-agent-shot' }],
];
const shots = [...surfaces.map(([name, act, options]) => [name, same[name] ?? act, options]), ...added, ['49-home-1920', undefined, { viewport: { width: 1920, height: 1080 } }],
  ['50-home-900', undefined, { viewport: { width: 900, height: 1000 } }]];
const browser = await launchBrowser();
try {
  for (const story of shots) {
    const [name, , options = {}] = story;
    if (!select.test(name)) continue;
    const viewports = options.viewport ? [options.viewport] : options.agent ? agentSizes : sizes.filter(({ width }) =>
      !(options.wide && width < 640) && !(options.narrow && width >= 640));
    for (const viewport of viewports) for (const mode of modes) {
      const filename = `${name}-${viewport.width < 640 ? 'narrow' : 'wide'}-${mode}.png`;
      try {
        await scenario(browser, { ...options, viewport, mode, signedOff: true }, async (session) => {
          const { page } = session;
          const root = await show(story, session, viewport, mode);
          await page.mouse.move(viewport.width - 2, 2);
          await settled(root);
          await chartsDrawn(root);
          await fits(root, name);
          const fullPage = /^(0[1-9]|1[0-2]|29|4[356]|49|50|7[0-4])-/.test(name);
          await page.screenshot({ path: resolve(output, filename), fullPage, animations: 'disabled', timeout: 10000 });
        });
      } catch (error) {
        process.exitCode = 1;
        console.error(`${filename} failed`, error);
      }
    }
  }
} finally { await browser.close(); }
