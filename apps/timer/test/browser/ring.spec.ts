import type { Locator } from '@playwright/test';
import { expect, test } from './served.js';

async function expectTimeInsideRing(timer: Locator, text: string) {
  const digits = timer.getByRole('timer');
  await expect(digits).toHaveText(text);
  // Use the text's own bounds, even if it overflows its element, and the inside edge of the SVG stroke.
  const overflow = await digits.evaluate((node) => {
    const track = node.closest('.dial')!.querySelector<SVGCircleElement>('circle.track')!;
    const range = document.createRange();
    range.selectNodeContents(node);
    const textBox = range.getBoundingClientRect();
    const circle = track.getBoundingClientRect();
    const cx = (circle.left + circle.right) / 2;
    const cy = (circle.top + circle.bottom) / 2;
    const dx = Math.max(Math.abs(textBox.left - cx), Math.abs(textBox.right - cx));
    const dy = Math.max(Math.abs(textBox.top - cy), Math.abs(textBox.bottom - cy));
    const scale = circle.width / (2 * track.r.baseVal.value);
    const innerRadius = circle.width / 2 - scale * parseFloat(getComputedStyle(track).strokeWidth) / 2;
    return Math.hypot(dx, dy) - innerRadius;
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const [size, width] of [['desktop', 1280], ['phone', 390]] as const) {
  test(`hour-long readouts fit the board and full-page Rings on ${size}`, async ({ page, board }) => {
    await page.setViewportSize({ width, height: 844 });
    for (const [duration, name] of [['1:58:28', 'Long run'], ['23:59:59', 'All day']]) {
      const { id } = board.run('start', duration, '--name', name).timer.definition;
      board.run('reset', id);
    }
    await page.addInitScript(() => {
      localStorage.setItem('subset-timer-appearance', JSON.stringify({ family: 'default', mode: 'light', timerStyle: 'ring' }));
    });
    await page.goto(board.url);
    await page.evaluate(() => document.fonts.ready);
    for (const [text, name] of [['1:58:28', 'Long run'], ['23:59:59', 'All day']]) {
      const card = page.getByRole('article', { name });
      await expectTimeInsideRing(card, text);
      await card.locator('header').click();
      const full = page.getByRole('region', { name, exact: true });
      await expectTimeInsideRing(full, text);
      await full.getByRole('button', { name: 'Back to all timers' }).click();
    }
  });
}
