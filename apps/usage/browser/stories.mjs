import { namedControls } from './accessibility.mjs';
import { at, button, chartsDrawn, dialog, fits, heading, modes, open, openAgent, scenario, settled, sizes } from './browser.mjs';

export const pages = [
  ['02-running-out', 'runs-out', 'Running out'], ['03-spend', 'spend', 'Spend'],
  ['04-coding', 'coding', 'AI coding passes'], ['05-sandboxes', 'sandbox', 'Sandboxes and CI'],
  ['06-hosting', 'hosting', 'Hosting and cloud'], ['07-ai-platforms', 'ai', 'AI platforms'],
  ['08-other-saas', 'saas', 'Other SaaS'], ['09-provider-limits', 'coding/claude-code', /^Claude/],
  ['10-provider-money', 'ai/openrouter', /^OpenRouter/], ['11-accounts', 'accounts', 'Accounts'],
];
export const coding = (page) => at(page, 'coding', 'AI coding passes');
export async function settings(page, section, width) {
  if (width < 640) await button(page, 'Menu').click();
  await button(page.getByRole('navigation', { name: 'App' }), 'Settings').click();
  await button(page.getByRole('navigation', { name: 'Settings' }), section).click();
  const panel = section === 'Appearance' && width >= 640 ? dialog(page, 'Appearance') : dialog(page, 'Settings');
  await panel.waitFor();
  return panel;
}
export async function detail(page, name) {
  await at(page, 'accounts', 'Accounts');
  await accountButton(page, name).click();
  const panel = dialog(page, 'Account');
  await panel.waitFor();
  return panel;
}
export function accountButton(page, name) {
  const prefix = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return button(page.getByRole('region', { name: 'Accounts' }), new RegExp(`^(?:Open )?${prefix}(?:\\s|$)(?!copy\\b)`));
}
export const rename = (panel) => panel.locator('[data-ui-tip="Rename"]').click();
export const remove = (panel) => button(panel, 'Remove…').click();
export async function setup(page, provider) {
  await at(page, 'add/any', 'Add an account');
  await button(page.locator('.plist'), provider).click();
  await page.getByRole('group', { name: 'Account setup' }).waitFor();
}
export async function startLogin(page) {
  await setup(page, /^ChatGPT\b/);
  await button(page, /in the browser/i).click();
  await button(page, 'Check and add').click();
  await page.getByText('Waiting for ChatGPT sign-in', { exact: true }).waitFor();
}
export async function banked(page) {
  await coding(page);
  await button(page.locator('#account-current'), /banked resets?$/).click();
  const panel = dialog(page, /^Resets/);
  await panel.waitFor();
  return panel;
}
async function trend(page) {
  await coding(page);
  const expand = button(page, 'Expand trend chart of ChatGPT Personal');
  await expand.locator('..').hover();
  await expand.click();
  await dialog(page, /Personal trend/).waitFor();
}
async function style(page, width, value) {
  await coding(page);
  const look = await settings(page, 'Appearance', width);
  await look.getByText(value, { exact: true }).click();
  await page.keyboard.press('Escape');
  await look.waitFor({ state: 'hidden' });
}

export const surfaces = [
  ['01-home'],
  ...pages.map(([name, path, title]) => [name, ({ page }) => at(page, path, title)]),
  ['12-add-list', ({ page }) => at(page, 'add/any', 'Add an account')],
  ['13-add-key-found', async ({ page }) => {
    await setup(page, /^OpenRouter/);
    await button(page, 'OPENROUTER_PREVIEW_KEY').click();
  }],
  ['14-add-key-missing', async ({ page }) => {
    await setup(page, /^Depot/);
    await page.getByRole('textbox', { name: /variable name/i }).fill('DEPOT_NOT_SET_TOKEN');
    await button(page, 'Check and add').click();
    await page.getByRole('alert').filter({ hasText: /isn.t set where Subset runs/i }).waitFor();
  }],
  ['15-add-chatgpt-browser', async ({ page }) => {
    await setup(page, /^ChatGPT\b/);
    await button(page, /in the browser/i).click();
  }],
  ['16-add-claude-folder', async ({ page }) => {
    await setup(page, /^Claude\b/);
    await button(page, /Another Claude Code folder/).click();
    await page.getByRole('textbox', { name: 'Folder' }).waitFor();
  }],
  ['18-details-limits', ({ page }) => detail(page, 'ChatGPT Personal')],
  ['19-details-money', ({ page }) => detail(page, 'OpenRouter Personal')],
  ['20-details-blocked', ({ page }) => detail(page, 'ChatGPT Side project')],
  ['21-details-rename', async ({ page }) => rename(await detail(page, 'Claude Personal'))],
  ['22-details-collector', ({ page }) => detail(page, 'Claude Field notes')],
  ['23-details-remove', async ({ page }) => remove(await detail(page, 'ChatGPT Studio'))],
  ['24-resets', ({ page }) => banked(page)],
  ['25-banked-reset-ask', async ({ page }) => button(await banked(page), 'Use a reset…').click()],
  ['26-trend', ({ page }) => trend(page)],
  ['27-view-options', async ({ page }) => {
    await coding(page);
    await button(page, 'View options').click();
    await page.getByLabel('Sort by').waitFor();
  }],
  ['28-show-or-hide', async ({ page }) => {
    await coding(page);
    await button(page, 'Show or hide on Claude cards').click();
    await page.getByRole('switch', { name: /weekly/i }).first().waitFor();
  }],
  ['29-filter-provider', async ({ page }) => {
    await coding(page);
    await button(page.getByRole('toolbar', { name: 'Filter by provider' }), /^Claude/).click();
  }],
  ...['Refresh', 'Local sign-ins', 'History', 'In your agent', 'Appearance'].map((section, index) => [
    ['30-settings-refresh', '31-settings-sign-ins', '32-settings-history', '33-settings-agent', '34-settings-appearance'][index],
    ({ page, width }) => settings(page, section, width),
  ]),
  ...['Solid', 'Line', 'Dots', 'Ticks', 'Ring'].map((value, index) => [
    `${35 + index}-bars-${value.toLowerCase()}`, ({ page, width }) => style(page, width, value),
  ]),
  ['40-first-run', async ({ page }) => page.getByRole('region', { name: 'Local sign-ins' }).waitFor(), { set: 'first-run' }],
  ['41-loading', async ({ page }) => page.getByRole('status', { name: 'Loading accounts' }).waitFor(), { set: 'loading' }],
  ['42-refresh-failed', async ({ page }) => {
    await button(page, 'Refresh').click();
    await page.getByRole('alert').filter({ hasText: /Could not refresh usage\. These are the last values it read/ }).waitFor();
    await page.getByRole('heading', { name: 'Spend this period' }).waitFor();
  }, { set: 'offline', allowStatusFailure: true }],
  ['43-many-accounts', async ({ page }) => {
    await coding(page);
    await page.getByRole('article').filter({ has: button(page.locator('h3'), 'Claude') })
      .getByText('11 accounts', { exact: true }).waitFor();
  }, { set: 'many' }],
  ['45-limits-left', ({ page, width }) => style(page, width, 'Left')],
  ['46-agent-view', undefined, { agent: true }],
  ['47-agent-provider', async ({ root }) => {
    await button(root.getByRole('toolbar', { name: 'Filter by provider' }), /^OpenRouter/).click();
    await button(root.locator('h3'), 'OpenRouter').click();
    await heading(root, /^OpenRouter/).waitFor();
  }, { agent: true }],
  ['48-menu', async ({ page }) => {
    await button(page, 'Menu').click();
    await dialog(page, 'Usage').waitFor();
  }, { narrow: true }],
  ['48-menu-folded', async ({ page }) => {
    await button(page, 'Hide the menu').click();
    await button(page, 'Show the menu').waitFor();
  }, { wide: true }],
  ['51-sign-in-waiting', ({ page }) => startLogin(page)],
  ['52-sign-in-failed', async ({ page }) => {
    await startLogin(page);
    await page.getByText('Sign-in failed', { exact: true }).waitFor({ timeout: 7000 });
  }, { signIn: 'failed' }],
  ['53-message', async ({ page }) => {
    await startLogin(page);
    await button(page, 'Cancel').click();
    await page.getByText('Sign-in cancelled.', { exact: true }).waitFor();
  }],
];

export async function show([, act, options = {}], { page, server }, viewport, mode) {
  const root = options.agent ? await openAgent(page, server, mode) : page;
  if (!options.agent) await open(page, server, { pending: options.set === 'loading' });
  await act?.({ page, root, server, width: viewport.width });
  return root;
}

/** One test per mode, side by side, at one width. The widths are separate files, so a slow browser still ends in time. */
export async function checkSurfaces(t, browser, viewport, stories) {
  await Promise.all(modes.map((mode) =>
    t.test(`${viewport.width}px ${mode}`, async () => {
      for (const story of stories) {
        const [name, , options = {}] = story;
        if ((options.wide && viewport.width < 640) || (options.narrow && viewport.width >= 640)) continue;
        try {
          await scenario(browser, { ...options, viewport, mode }, async (session) => {
            const root = await show(story, session, viewport, mode);
            await settled(root);
            await chartsDrawn(root);
            await fits(root, name);
            await namedControls(root.locator('body'));
          });
        } catch (cause) { throw new Error(`${name} at ${viewport.width}px in ${mode}: ${cause.message}`, { cause }); }
      }
    }),
  ));
}
