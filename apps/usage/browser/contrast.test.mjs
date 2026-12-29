import { after, before, test } from 'node:test';
import { contrast } from './accessibility.mjs';
import { at, launchBrowser, modes, open, scenario, settled, sizes } from './browser.mjs';
import { coding, detail, settings } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

for (const [index, mode] of modes.entries()) {
  const viewport = sizes[index];
  test(`${viewport.width}px: rendered text meets 4.5:1 in every ${mode} scheme`, { timeout: 48000 }, async () => {
    await scenario(browser, { set: 'states', viewport, mode }, async ({ page, server }) => {
      await open(page, server);
      await coding(page);
      const first = await settings(page, 'Appearance', viewport.width);
      const list = first.getByRole('radiogroup', { name: 'Colour scheme' });
      const families = await list.locator('input').evaluateAll((nodes) => nodes.map((node) => node.value));
      await page.keyboard.press('Escape');
      for (const family of families) {
        const panel = await settings(page, 'Appearance', viewport.width);
        await panel.getByRole('radiogroup', { name: 'Colour scheme' }).locator(`label:has(input[value="${family}"])`).click();
        await settled(page);
        try {
          await contrast(panel);
          await page.keyboard.press('Escape');
          await settled(page);
          await contrast(page.locator('body'));
          await at(page, 'ai', 'AI platforms');
          await settled(page);
          await contrast(page.locator('body'));
          const account = await detail(page, 'Vercel Personal');
          await settled(page);
          await contrast(account);
          await page.keyboard.press('Escape');
          await coding(page);
        } catch (cause) { throw new Error(`Contrast in ${family} ${mode}`, { cause }); }
      }
    });
  });
}
