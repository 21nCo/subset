import { after, before, test } from 'node:test';
import { launchBrowser, sizes } from './browser.mjs';
import { checkSurfaces, surfaces } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

const pages = surfaces.filter(([name]) => /^(0[1-9]|1[0-6]|4[0-3]|4[5678]|5[123])-/.test(name));
test('Pages, forms and notices', { concurrency: 2, timeout: 150000 }, (t) => checkSurfaces(t, browser, sizes[1], pages));
