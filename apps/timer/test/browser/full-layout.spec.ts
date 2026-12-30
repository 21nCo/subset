import { expect, test } from './served.js';

for (const style of ['meter', 'display', 'ring'] as const) {
  test(`the desktop ${style} full page centres timers without remaining steps`, async ({ page, board }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    board.run('start', '25m', '--name', 'Tea');
    board.run('start', 'stopwatch', '--name', 'Reading');
    board.run('start', 'interval', '--work', '10m', '--rest', '5m', '--rounds', '4', '--name', 'Rowing');
    const { id } = board.run('start', 'interval', '--work', '5m', '--rest', '1m', '--rounds', '1', '--name', 'Finished run').timer.definition;
    board.run('skip', id);
    board.run('skip', id);
    await page.addInitScript((timerStyle) => {
      localStorage.setItem('subset-timer-appearance', JSON.stringify({ family: 'default', mode: 'light', timerStyle }));
    }, style);
    await page.goto(board.url);

    for (const name of ['Tea', 'Reading', 'Finished run', 'Rowing']) {
      await page.getByRole('article', { name }).getByRole('heading', { name }).click();
      const full = page.getByRole('region', { name, exact: true });
      await expect(full.getByRole('timer')).toBeVisible();
      const hasSteps = name === 'Rowing';
      await expect(full.getByText(style === 'meter' ? 'Workout' : 'Up next', { exact: true })).toHaveCount(hasSteps ? 1 : 0);
      if (!hasSteps) {
        const offset = await full.evaluate((view) => {
          const centre = (box: DOMRect) => box.left + box.width / 2;
          const middle = centre(view.getBoundingClientRect());
          const digits = document.createRange();
          digits.selectNodeContents(view.querySelector('[role="timer"]')!);
          const controls = view.querySelector('.controls')!.getBoundingClientRect();
          return Math.max(Math.abs(centre(digits.getBoundingClientRect()) - middle), Math.abs(centre(controls) - middle));
        });
        expect(offset).toBeLessThan(1);
      }
      await full.getByRole('button', { name: 'Back to all timers' }).click();
    }
  });
}
