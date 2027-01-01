import { expect, test } from './served.js';

test('the expanded Ring and time fit beside the workout steps', async ({ page, board }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  const { id } = board.run('start', 'interval', '--work', '10m', '--rest', '5m', '--rounds', '4', '--name', 'Rowing').timer.definition;
  board.run('pause', id);
  await page.addInitScript(() => {
    localStorage.setItem('subset-timer-appearance', JSON.stringify({ family: 'default', mode: 'light', timerStyle: 'ring' }));
  });
  await page.goto(board.url);
  await page.getByRole('article', { name: 'Rowing' }).getByRole('heading', { name: 'Rowing' }).click();
  const full = page.getByRole('region', { name: 'Rowing', exact: true });
  await expect(full.getByText('Up next', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const { stage, dial, readout, steps } = await full.evaluate((view) => {
    const bounds = (selector: string) => view.querySelector(selector)!.getBoundingClientRect().toJSON();
    const digits = document.createRange();
    digits.selectNodeContents(view.querySelector('[role="timer"]')!);
    return { stage: bounds('.ring-stage'), dial: bounds('.dial'), readout: digits.getBoundingClientRect().toJSON(), steps: bounds('.steps') };
  });
  expect(dial.left).toBeGreaterThanOrEqual(stage.left - 0.5);
  expect(dial.right).toBeLessThanOrEqual(stage.right + 0.5);
  expect(dial.right).toBeLessThan(steps.left);
  expect(readout.left).toBeGreaterThan(dial.left);
  expect(readout.right).toBeLessThan(dial.right);
});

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

for (const style of ['meter', 'display', 'ring'] as const) {
  test(`${style} cards stay inside a page 320 px wide`, async ({ page, board }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    board.run('start', '1:58:28', '--name', 'Long run');
    const { id } = board.run('start', 'interval', '--work', '10m', '--rest', '5m', '--rounds', '4', '--name', 'Rowing').timer.definition;
    board.run('pause', id);
    await page.addInitScript((timerStyle) => {
      localStorage.setItem('subset-timer-appearance', JSON.stringify({ family: 'default', mode: 'light', timerStyle }));
    }, style);
    await page.goto(board.url);
    await expect(page.getByRole('article')).toHaveCount(2);
    await page.evaluate(() => document.fonts.ready);
    const past = await page.getByRole('article').evaluateAll((cards) => cards.map((card) => {
      const edge = card.parentElement!.getBoundingClientRect().right;
      const controls = [...card.querySelectorAll('button')].map((button) => button.getBoundingClientRect().right);
      return Math.max(card.getBoundingClientRect().right, ...controls) - edge;
    }));
    expect(Math.max(...past)).toBeLessThanOrEqual(0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('the digits of a Display card stay inside it at every window width', async ({ page, board }) => {
  for (const time of ['25:00', '1:58:28', '23:59:59']) board.run('reset', board.run('start', time, '--name', `Timer ${time}`).timer.definition.id);
  board.run('pause', board.run('start', 'interval', '--work', '23:59:59', '--rest', '5m', '--rounds', '4', '--name', 'Long steps').timer.definition.id);
  await page.addInitScript(() => {
    localStorage.setItem('subset-timer-appearance', JSON.stringify({ family: 'default', mode: 'light', timerStyle: 'display' }));
  });
  await page.goto(board.url);
  await expect(page.getByRole('article')).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 360, 390, 800, 1052, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const past = await page.getByRole('timer').evaluateAll((times) => times.map((time) => {
      const digits = document.createRange();
      digits.selectNodeContents(time);
      return digits.getBoundingClientRect().right - time.closest('article')!.getBoundingClientRect().right;
    }));
    expect(Math.max(...past), `at ${width} px`).toBeLessThan(0);
  }
});
