import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { at, launchBrowser, open, scenario } from './browser.mjs';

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
