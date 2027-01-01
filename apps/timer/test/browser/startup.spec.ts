import type { Page } from '@playwright/test';
import type { TimerBoardResult } from '@subset.dev/timer-core';
import { expect, test } from './served.js';

test('the board opens on its first stream', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  board.run('start', 'interval', '--work', '10m', '--rest', '5m', '--rounds', '4', '--name', 'Rowing');
  await page.goto(board.url);
  await expect(page.getByRole('article')).toHaveCount(2, { timeout: 5_000 });
});

type FirstReply = 'no-state' | 'no-headers' | 'unavailable' | 'refused' | 'stalled-session' | { structuredContent: TimerBoardResult };

async function firstStreams(page: Page, replies: FirstReply[]) {
  await page.clock.install();
  await page.addInitScript((replies) => {
    const send = window.fetch.bind(window);
    let attempts = 0;
    const streamTimes: number[] = [];
    Object.defineProperty(window, 'timerStreamAttempts', { get: () => attempts });
    Object.defineProperty(window, 'timerStreamTimes', { get: () => streamTimes });
    window.fetch = (input, init) => {
      if (input === '/api/session' && replies[attempts] === 'stalled-session') {
        attempts++;
        return new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        });
      }
      if (input !== '/api/events') return send(input, init);
      streamTimes.push(Date.now());
      const reply = replies[attempts++];
      const signal = init?.signal;
      if (typeof reply === 'object') return Promise.resolve(new Response(`event: state\ndata: ${JSON.stringify(reply)}\n\n`));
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

test('after receiving state, two stream timeouts keep retrying with growing pauses', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  const { structuredContent } = board.run('list');
  await firstStreams(page, [{ structuredContent }, 'no-state', 'no-headers']);
  await page.goto(board.url);
  await expect(page.getByRole('article', { name: 'Tea' })).toBeVisible();
  await expect(page.getByRole('status').first()).toHaveText('Timer is not answering. Trying again…');
  await page.clock.runFor(1_200);
  await expect.poll(() => streamAttempts(page)).toBe(2);
  await page.clock.runFor(7_200);
  await expect.poll(() => streamAttempts(page)).toBe(3);
  await page.clock.runFor(9_200);
  await expect.poll(() => streamAttempts(page)).toBe(4);
  await expect(page.getByRole('status').first()).toBeEmpty();
  const [, first, second, recovered] = await page.evaluate(() => Reflect.get(window, 'timerStreamTimes'));
  expect(second - first).toBeGreaterThanOrEqual(7_000);
  expect(recovered - second).toBeGreaterThanOrEqual(9_000);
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

test('the first state has its full time from when the stream opens', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  const sent = { '/api/session': 0, '/api/events': 0 };
  for (const path of ['/api/session', '/api/events'] as const) {
    await page.route(`**${path}`, async (route) => {
      sent[path] += 1;
      await new Promise((resolve) => { setTimeout(resolve, 3_000); });
      await route.continue().catch(() => {}); // The page may have ended the call.
    });
  }
  await page.goto(board.url);
  await expect(page.getByRole('article', { name: 'Tea' })).toBeVisible({ timeout: 12_000 });
  expect(sent).toEqual({ '/api/session': 1, '/api/events': 1 });
});
