import type { Page } from '@playwright/test';
import { expect, test } from './served.js';

test('the board opens on its first stream', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  board.run('start', 'interval', '--work', '10m', '--rest', '5m', '--rounds', '4', '--name', 'Rowing');
  await page.goto(board.url);
  await expect(page.getByRole('article')).toHaveCount(2, { timeout: 5_000 });
});

async function stallFirstStreams(page: Page, count: number) {
  await page.clock.install();
  await page.addInitScript((count) => {
    const send = window.fetch.bind(window);
    let attempts = 0;
    Object.defineProperty(window, 'timerStreamAttempts', { get: () => attempts });
    window.fetch = (input, init) => {
      if (input === '/api/events' && ++attempts <= count) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: heartbeat\ndata: {}\n\n'));
            const signal = init?.signal;
            signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          }
        });
        return Promise.resolve(new Response(stream));
      }
      return send(input, init);
    };
  }, count);
}

const streamAttempts = (page: Page) => page.evaluate(() => Reflect.get(window, 'timerStreamAttempts'));

test('a stream that sends no state gets one automatic retry', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  await stallFirstStreams(page, 1);
  await page.goto(board.url);
  await expect.poll(() => streamAttempts(page)).toBe(1);
  await page.clock.runFor(6_500);
  await expect(page.getByRole('article', { name: 'Tea' })).toBeVisible();
  expect(await streamAttempts(page)).toBe(2);
});

test('two streams without state offer a way to try again', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  await stallFirstStreams(page, 2);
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
