import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright-core';
import { previewTime } from '../../../packages/usage/test/fixtures/dashboard-accounts.mjs';
import { signedOffTime } from '../../../packages/usage/test/fixtures/signed-off-accounts.mjs';
import { startServer } from './server.mjs';

export const sizes = [{ width: 1440, height: 1000 }, { width: 390, height: 844 }];
export const modes = ['light', 'dark'];
export const heading = (page, name) => page.getByRole('heading', { level: 1, name });
export const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
export const dialog = (page, name) => page.getByRole('dialog', { name, exact: typeof name === 'string' });

export function launchBrowser() {
  const choice = process.env.USAGE_BROWSER ?? 'chromium';
  const engines = { chromium, firefox, webkit };
  if (!Object.hasOwn(engines, choice)) throw new Error('USAGE_BROWSER must be chromium, firefox or webkit.');
  return engines[choice].launch({ timeout: 15000 });
}

export async function scenario(browser, { set, viewport = sizes[0], mode = 'light', storage = {}, signIn,
  allowStatusFailure = false, allowFailure = () => false, signedOff = false } = {}, run) {
  const now = signedOff ? signedOffTime : previewTime;
  const server = await startServer({ set, now, signIn, signedOff });
  let context;
  try {
    context = await browser.newContext({ viewport, colorScheme: mode, locale: 'en-US', timezoneId: 'UTC',
      reducedMotion: 'reduce', hasTouch: viewport.width <= 390 });
    const external = [], errors = [], failures = [];
    context.on('request', (request) => {
      const url = new URL(request.url());
      if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && url.origin !== server.origin) external.push(url.origin);
    });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return url.origin === server.origin || ['blob:', 'data:', 'about:'].includes(url.protocol) ? route.continue() : route.abort();
    });
    await context.routeWebSocket(/.*/, (socket) => {
      external.push(new URL(socket.url()).origin);
      socket.close();
    });
    context.on('response', (response) => {
      if (response.status() < 400 || allowedFailure(response.url(), response.status())) return;
      failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    function allowedFailure(url, status) {
      return allowFailure(url, status, server.origin) || allowStatusFailure && url === `${server.origin}/api/status` && (status === undefined || status === 503);
    }
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    page.setDefaultNavigationTimeout(6500);
    // WebKit refuses a read that the old page starts once its reload has begun, and raises an error for it. The read is never sent.
    // Its message names no method, so the page notes each call before making it. A write that is refused stays a fault.
    let reloading = false;
    const sent = new Set();
    const asked = new Map();
    await page.addInitScript(() => {
      const send = window.fetch;
      window.fetch = (input, init) => {
        console.debug(`fixture fetch ${(init?.method ?? input?.method ?? 'GET').toUpperCase()} ${input?.url ?? input}`);
        return send(input, init);
      };
    });
    page.on('console', (message) => {
      const [, method, path] = /^fixture fetch (\S+) (\S+)$/.exec(message.text()) ?? [];
      if (!method) return;
      const url = new URL(path, server.origin).href;
      asked.set(url, [...(asked.get(url) ?? []), method]);
    });
    const reload = page.reload.bind(page);
    page.reload = (...options) => { reloading = true; sent.clear(); asked.clear(); return reload(...options); };
    page.on('request', (request) => sent.add(request.url()));
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) reloading = false; });
    const neverSent = ({ name, message }) => {
      // Playwright splits "Fetch API cannot load http://… due to access control checks." after the first colon.
      const url = `http:/${/^(\/\S+) due to access control checks\.$/.exec(message)?.[1]}`;
      return reloading && name === 'Fetch API cannot load http' && !sent.has(url)
        && ['history', 'measure-history'].some((path) => url === `${server.origin}/api/${path}`)
        && !!asked.get(url)?.every((method) => method === 'GET' || method === 'HEAD');
    };
    page.on('pageerror', (error) => {
      if (neverSent(error)) return;
      // A notice, not a fault: the browser reports the size it had no time for in the next frame. WebKit raises it as an error.
      if (error.message !== 'ResizeObserver loop completed with undelivered notifications.') errors.push(error.message);
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (allowedFailure(message.location().url) || (allowStatusFailure && /Failed to load resource.*\b503\b/i.test(message.text()))) return;
      errors.push(message.text());
    });
    await page.clock.setFixedTime(new Date(now));
    if (Object.keys(storage).length) await page.addInitScript((values) => {
      // New documents on reload use what the app saved, even if a test plants an older preference.
      try {
        if (sessionStorage.getItem('usage-fixture-initialized')) return;
        sessionStorage.setItem('usage-fixture-initialized', '1');
        for (const [key, value] of Object.entries(values)) localStorage.setItem(`subset.usage.${key}`, value);
      } catch { /* A sandboxed agent frame can lack storage. */ }
    }, storage);
    try { await run({ page, server }); } catch (error) {
      // What was on the page says more than the line that failed.
      const text = await Promise.all(page.frames().map((frame) => frame.locator('body').innerText({ timeout: 1000 }).catch(() => '')));
      error.message += `\nAt ${page.url().replace(/session=.*/, 'session=…')}\n${text.join('\n').replace(/\s+/g, ' ').slice(0, 1200)}`;
      throw error;
    }
    assert.deepEqual(external, [], 'Requests outside the fixture origin');
    assert.deepEqual(errors, [], 'Browser errors');
    assert.deepEqual(failures, [], 'Failed HTTP responses');
  } finally {
    try { await context?.close(); } finally { await server.close(); }
  }
}

export async function open(page, server, { pending = false } = {}) {
  await page.goto(server.openingUrl(), { waitUntil: 'domcontentloaded' });
  if (!pending) await page.getByRole('heading', { name: 'Spend this period', exact: true })
    .or(page.getByRole('heading', { name: 'See what’s left everywhere you pay for usage' })).waitFor();
}

export async function at(page, path, name) {
  // Use the address as a user opening a saved link would. Keep actual navigation for the Back test.
  await page.evaluate((hash) => { location.hash = hash; }, path ? `/${path}` : '');
  await heading(page, name).waitFor();
}

export async function openAgent(page, server, mode, { storage = false } = {}) {
  await page.goto(`${server.origin}/agent?theme=${mode}${storage ? '&storage=1' : ''}`);
  const frame = page.frameLocator('iframe');
  await heading(frame, 'Usage').waitFor();
  await frame.getByRole('heading', { name: 'Spend this period' }).waitFor();
  return frame;
}

export async function fits(root, label) {
  const overflow = await root.locator('html').evaluate((html) => {
    const excess = (node) => node ? node.scrollWidth - node.clientWidth : 0;
    return Math.max(excess(html), excess(document.body), excess(document.querySelector('.host')),
      excess(document.querySelector('.home')), ...[...document.querySelectorAll('dialog[open]')].map(excess));
  });
  assert.ok(overflow <= 1, `${label} has ${overflow}px of sideways overflow`);
}

export async function settled(root) {
  await root.locator('html').evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

export async function chartsDrawn(root) {
  const room = root.locator('.trend .room:visible');
  if (await room.count()) await root.locator('html').evaluate(async () => {
    await new Promise((done, reject) => {
      const expires = performance.now() + 3500;
      const check = () => {
        if ([...document.querySelectorAll('.trend .room')].every((room) => !room.getClientRects().length || room.querySelector('svg'))) done();
        else if (performance.now() > expires) reject(new Error('A trend chart did not draw'));
        else requestAnimationFrame(check);
      };
      check();
    });
  });
}
