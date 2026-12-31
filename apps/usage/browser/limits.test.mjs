import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launchBrowser, open, scenario } from './browser.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

for (const [set, route, data, message] of [
  ['limits', '/api/profiles', { provider: 'openrouter', credentials: { key: 'OPENROUTER_PREVIEW_KEY' } },
    'The dashboard already has 50 accounts.'],
  ['legacy-limit', '/api/profiles/current', {}, 'The dashboard already has 20 accounts.'],
]) {
  test(`${set}: the fixture applies the stored account limit`, { timeout: 10000 }, async () => {
    await scenario(browser, { set }, async ({ page, server }) => {
      await open(page, server);
      const count = server.snapshot().profiles.profiles.length;
      const session = await page.evaluate(() => localStorage.getItem('subset-usage.session'));
      const response = await page.request.post(server.origin + route, { data,
        headers: { Origin: server.origin, 'X-Subset-Request': '1', 'X-Subset-Session': session } });
      assert.equal(response.status(), 400);
      assert.deepEqual(await response.json(), { error: message });
      assert.equal(server.snapshot().profiles.profiles.length, count);
    });
  });
}
