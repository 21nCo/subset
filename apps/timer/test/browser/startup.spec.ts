import type { Page } from '@playwright/test';
import { expect, test } from './served.js';

test('the board opens on its first stream', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  board.run('start', 'interval', '--work', '10m', '--rest', '5m', '--rounds', '4', '--name', 'Rowing');
  await page.goto(board.url);
  await expect(page.getByRole('article')).toHaveCount(2, { timeout: 5_000 });
});

type FirstReply = 'no-state' | 'no-headers' | 'unavailable' | 'refused' | 'stalled-session';

async function firstStreams(page: Page, replies: FirstReply[]) {
  await page.clock.install();
  await page.addInitScript((replies) => {
    const send = window.fetch.bind(window);
    let attempts = 0;
    Object.defineProperty(window, 'timerStreamAttempts', { get: () => attempts });
    window.fetch = (input, init) => {
      if (input === '/api/session' && replies[attempts] === 'stalled-session') {
        attempts++;
        return new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        });
      }
      if (input !== '/api/events') return send(input, init);
      const reply = replies[attempts++];
      const signal = init?.signal;
      if (reply === 'no-headers') {
        return new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      if (reply === 'unavailable') return Promise.resolve(new Response(null, { status: 503 }));
      if (reply === 'refused') return Promise.reject(new TypeError('Connection refused'));
      if (reply === 'no-state') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: heartbeat\ndata: {}\n\n'));
            signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          }
        });
        return Promise.resolve(new Response(stream));
      }
      return send(input, init);
    };
  }, replies);
}

const streamAttempts = (page: Page) => page.evaluate(() => Reflect.get(window, 'timerStreamAttempts'));

test('a stream that sends no state gets one automatic retry', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  await firstStreams(page, ['no-state']);
  await page.goto(board.url);
  await expect.poll(() => streamAttempts(page)).toBe(1);
  await page.clock.runFor(6_500);
  await expect(page.getByRole('article', { name: 'Tea' })).toBeVisible();
  expect(await streamAttempts(page)).toBe(2);
});

test('two streams without state offer a way to try again', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  await firstStreams(page, ['no-state', 'no-state']);
  await page.goto(board.url);
  await expect.poll(() => streamAttempts(page)).toBe(1);
  await page.clock.runFor(6_500);
  await expect.poll(() => streamAttempts(page)).toBe(2);
  await page.clock.runFor(10_000);
  expect(await streamAttempts(page)).toBe(2);
  await expect(page.getByRole('status')).toHaveText('Timer didn’t receive a state update.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('article', { name: 'Tea' })).toBeVisible();
  expect(await streamAttempts(page)).toBe(3);
});

for (const failure of ['unavailable', 'refused'] as const) {
  test(`the ${failure} retry returns to normal connection recovery`, async ({ page, board }) => {
    board.run('start', '25m', '--name', 'Tea');
    await firstStreams(page, ['no-state', failure]);
    await page.goto(board.url);
    await expect.poll(() => streamAttempts(page)).toBe(1);
    await page.clock.runFor(6_100);
    await expect(page.getByRole('status')).toHaveText('Timer is not answering. Trying again…');
    expect(await streamAttempts(page)).toBe(2);
    await page.clock.runFor(1_100);
    await expect(page.getByRole('article', { name: 'Tea' })).toBeVisible();
    expect(await streamAttempts(page)).toBe(3);
  });
}

test('a stream that never sends headers uses the same startup deadline', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  await firstStreams(page, ['no-headers', 'no-headers']);
  await page.goto(board.url);
  await expect.poll(() => streamAttempts(page)).toBe(1);
  await page.clock.runFor(6_100);
  await expect.poll(() => streamAttempts(page)).toBe(2);
  await page.clock.runFor(5_100);
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(await streamAttempts(page)).toBe(2);
});

test('a session request that never answers times out and shows the browser gate', async ({ page, board }) => {
  await firstStreams(page, ['stalled-session']);
  await page.goto(board.url);
  await expect.poll(() => streamAttempts(page)).toBe(1);
  await page.clock.runFor(6_500);
  await expect(page.getByRole('button', { name: 'Use this browser' })).toBeVisible();
  expect(await streamAttempts(page)).toBe(2);
});
