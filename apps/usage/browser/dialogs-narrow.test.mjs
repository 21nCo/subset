import { after, before, test } from 'node:test';
import { launchBrowser, sizes } from './browser.mjs';
import { checkSurfaces, surfaces } from './stories.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

const dialogs = surfaces.filter(([name]) => /^(1[89]|2[0-9]|3[0-9])-/.test(name));
test('Account, trend and settings dialogs', { concurrency: 2, timeout: 150000 }, (t) => checkSurfaces(t, browser, sizes[1], dialogs));
