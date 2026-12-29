import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chartsDrawn, fits, launchBrowser, modes, scenario, settled, sizes } from './browser.mjs';
import { show, surfaces } from './stories.mjs';

const [folder, pattern] = process.argv.slice(2);
if (!folder) throw new Error('Usage: node apps/usage/browser/shots.mjs <output folder> [name regex]');
const output = resolve(folder);
const select = new RegExp(pattern ?? '');
await mkdir(output, { recursive: true });
const shots = [...surfaces, ['49-home-1920', undefined, { viewport: { width: 1920, height: 1080 } }],
  ['50-home-900', undefined, { viewport: { width: 900, height: 1000 } }]];
const browser = await launchBrowser();
try {
  for (const story of shots) {
    const [name, , options = {}] = story;
    if (!select.test(name)) continue;
    const viewports = options.viewport ? [options.viewport] : sizes.filter(({ width }) =>
      !(options.wide && width < 640) && !(options.narrow && width >= 640));
    for (const viewport of viewports) for (const mode of modes) {
      const filename = `${name}-${viewport.width < 640 ? 'narrow' : 'wide'}-${mode}.png`;
      try {
        await scenario(browser, { ...options, viewport, mode }, async (session) => {
          const { page } = session;
          const root = await show(story, session, viewport, mode);
          await page.mouse.move(viewport.width - 2, 2);
          await settled(root);
          await chartsDrawn(root);
          await fits(root, name);
          const fullPage = /^(0[1-9]|10|11|4[3567]|49|50)-/.test(name);
          await page.screenshot({ path: resolve(output, filename), fullPage, animations: 'disabled', timeout: 10000 });
        });
      } catch (error) {
        process.exitCode = 1;
        console.error(`${filename} failed`, error);
      }
    }
  }
} finally { await browser.close(); }
