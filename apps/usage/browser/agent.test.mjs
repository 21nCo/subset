import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { button, dialog, fits, heading, launchBrowser, modes, openAgent, scenario, settled, sizes } from './browser.mjs';
import { namedControls } from './accessibility.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const writes = /^(?:Add(?: an)? account|Add another|Pin\b|Unpin\b|Remove|Rename|Hide account|Show account|Settings|Use a reset|Use 1 reset|Install collector|Uninstall|Clear history|Use local sign-ins)/i;

async function readOnly(root) {
  for (const role of ['button', 'switch', 'link']) assert.equal(await root.getByRole(role, { name: writes }).count(), 0, role);
  await namedControls(root.locator('body'));
}

for (const viewport of sizes) for (const theme of modes) {
  test(`${viewport.width}px: agent view takes ${theme} from the chat`, { timeout: 16000 }, async () => {
    await scenario(browser, { set: 'states', viewport, mode: theme === 'dark' ? 'light' : 'dark' }, async ({ page, server }) => {
      const root = await openAgent(page, server, theme);
      await settled(root);
      assert.equal(await root.locator('.ui-root').getAttribute('data-ui-mode'), theme);
      assert.equal(await root.locator('.ui-root').evaluate((node) => getComputedStyle(node).colorScheme), theme);
      const disclosure = await root.locator('.disclosure').innerText();
      assert.match(disclosure, /endpoints are undocumented/i);
      for (const name of ['Claude Code', 'Factory Droid', 'Cursor', 'Devin', 'Pi', 'OpenCode', 'omp', 'Hermes', 'Antigravity']) assert.ok(disclosure.includes(name), name);
      assert.equal(await root.getByText('2 accounts are not shown.', { exact: true }).count(), 1);
      assert.equal(await root.getByText('1 hidden account not counted', { exact: true }).count(), 1);
      assert.equal(await root.getByText('Unlisted workspace', { exact: true }).count(), 0);
      await readOnly(root);
      await fits(root, 'agent Home');
      await button(root.getByRole('toolbar', { name: 'Filter by provider' }), /^ChatGPT/).click();
      await button(root.locator('h3'), 'ChatGPT').click();
      await heading(root, /^ChatGPT/).waitFor();
      await readOnly(root);
      await fits(root, 'agent provider');
      await button(root, /^Resets in/).first().click();
      const resets = dialog(root, /^Resets/);
      await resets.waitFor();
      await readOnly(root);
      assert.equal(await button(resets, /Use.*reset/i).count(), 0);
      await button(resets, 'Close').click();
      const before = await page.evaluate(() => window.fixtureTools.filter((tool) => tool === 'usage_status').length);
      assert.equal(before, 0, 'The first tool result comes from the chat without an extra read');
      await button(root, 'Refresh').click();
      await page.waitForFunction(() => window.fixtureTools.includes('usage_status'));
      assert.deepEqual(server.requests, [], 'Agent view uses the host protocol without local account API access');
    });
  });
}

test('the local sign-ins text starts at the margin of the page in a wide chat', { timeout: 16000 }, async () => {
  await scenario(browser, { set: 'states', viewport: { width: 1680, height: 900 } }, async ({ page, server }) => {
    const root = await openAgent(page, server, 'light');
    await settled(root);
    const edges = async (selector) => root.locator(selector).evaluate((node) => { const { left, right } = node.getBoundingClientRect(); return { left, right }; });
    const main = await edges('main');
    assert.ok(main.left > 100, 'the view is wide enough to be centred');
    assert.deepEqual(await edges('.disclosure'), main);
  });
});

test('the agent view shows the notice after receiving filtered history', { timeout: 16000 }, async () => {
  await scenario(browser, {}, async ({ page, server }) => {
    const root = await openAgent(page, server, 'light');
    await page.evaluate('usageStatus.structuredContent.localSignInsOff = quotaHistory.structuredContent.localSignInHistoryHidden = true');
    await button(root, 'Refresh').click();
    await root.getByText('Readings from local sign-ins are hidden while Use local sign-ins is off.').waitFor();
  });
});

test('the notice of a failed refresh starts at the margin of the page in a wide chat', { timeout: 16000 }, async () => {
  await scenario(browser, { set: 'states', viewport: { width: 1680, height: 900 } }, async ({ page, server }) => {
    const root = await openAgent(page, server, 'light');
    await page.evaluate("usageStatus.isError = true; usageStatus.content = [{ type: 'text', text: 'Try again later.' }]");
    await button(root, 'Refresh').click();
    await root.getByText('Could not refresh: Try again later.', { exact: true }).waitFor();
    const edges = async (selector) => root.locator(selector).evaluate((node) => { const { left, right } = node.getBoundingClientRect(); return { left, right }; });
    const main = await edges('main');
    assert.ok(main.left > 100, 'the view is wide enough to be centred');
    assert.deepEqual(await edges('.notice'), main);
  });
});

test('agent look preferences migrate independently of the dashboard in a chat that allows storage', { timeout: 10000 }, async () => {
  const storage = { 'mcp.sort': 'expiring', 'mcp.trends': 'false', appearance: '{"mode":"dark"}',
    look: '{"percent":"left","bars":"dots"}' };
  await scenario(browser, { storage }, async ({ page, server }) => {
    const root = await openAgent(page, server, 'light', { storage: true });
    const saved = await page.evaluate(() => Object.fromEntries(['look', 'mcp.look', 'mcp.sort', 'mcp.trends', 'appearance']
      .map((key) => [key, localStorage.getItem(`subset.usage.${key}`)])));
    assert.deepEqual(JSON.parse(saved['mcp.look']), {
      percent: 'used', bars: 'segments', trends: false, tileSize: 'medium', money: true, order: 'expiring', kinds: {}, off: {},
    });
    for (const [key, value] of Object.entries(storage)) assert.equal(saved[key], value, key);
    assert.equal(await root.locator('.ui-root').getAttribute('data-ui-mode'), 'light');
  });
});
