import type { Locator } from '@playwright/test';
import { expect, test } from './served.js';

const WORKOUT = ['start', 'interval', '--work', '10m', '--rest', '5m', '--rounds', '4', '--name', 'Rowing'];

/** Presses a menu item that asks twice, and checks that the menu stays open for the second press. */
async function pressTwice(scope: Locator, control: 'Reset' | 'Remove') {
  await scope.getByRole('button', { name: 'More actions for Rowing' }).click();
  const menu = scope.getByRole('group', { name: 'More actions for Rowing' });
  await menu.getByRole('button', { name: control, exact: true }).click();
  const second = menu.getByRole('button', { name: `Press again to ${control.toLowerCase()}` });
  await expect(second).toBeVisible();
  await second.click();
}

test('the board shows its timers, and a card starts, pauses and expands', async ({ page, board }) => {
  board.run('start', '25m', '--name', 'Tea');
  board.run(...WORKOUT);
  await page.goto(board.url);
  await expect(page.getByRole('article')).toHaveCount(2);
  const card = page.getByRole('article', { name: 'Tea' });
  await card.getByRole('button', { name: 'Pause' }).click();
  await expect(card.getByRole('button', { name: 'Resume' })).toBeVisible();
  await page.getByRole('article', { name: 'Rowing' }).focus();
  await page.keyboard.press('f');
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('article', { name: 'Rowing' })).toBeFocused();
});

for (const control of ['Reset', 'Remove'] as const) {
  test(`${control} in a card's menu stays open for its second press`, async ({ page, board }) => {
    board.run(...WORKOUT);
    await page.goto(board.url);
    const card = page.getByRole('article', { name: 'Rowing' });
    await pressTwice(card, control);
    if (control === 'Remove') await expect(card).toHaveCount(0);
    else await expect(card.getByRole('button', { name: 'Start' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'More actions for Rowing' })).toBeHidden();
  });
}

test('in the full page, Remove in the menu and the Reset button stay for their second press', async ({ page, board }) => {
  board.run(...WORKOUT);
  await page.goto(board.url);
  const card = page.getByRole('article', { name: 'Rowing' });
  await card.getByRole('button', { name: 'More actions for Rowing' }).click();
  await card.getByRole('button', { name: 'Expand' }).click();
  const controls = page.getByRole('group', { name: 'Rowing controls' }).filter({ visible: true });
  await controls.getByRole('button', { name: 'Reset', exact: true }).click();
  await controls.getByRole('button', { name: 'Press again to reset' }).click();
  await expect(controls.getByRole('button', { name: 'Start' })).toBeVisible();
  await pressTwice(controls, 'Remove');
  await expect(page.getByText('No timers yet.')).toBeVisible();
});

for (const location of ['card', 'full page']) {
  test(`a refused Remove closes the menu and shows the error on the ${location}`, async ({ page, board }) => {
    board.run(...WORKOUT);
    const message = 'The timer could not be removed.';
    let requests = 0;
    await page.route('**/api/ops/remove', (route) => {
      requests += 1;
      return route.fulfill({ status: 409, json: { error: { code: 'invalid_state', message } } });
    });
    await page.goto(board.url);
    const card = page.getByRole('article', { name: 'Rowing' });
    if (location === 'full page') await card.locator('header').click();
    const timer = location === 'card' ? card : page.getByRole('region', { name: 'Rowing', exact: true });
    await pressTwice(timer, 'Remove');
    await expect(timer.getByText(`Remove failed: ${message}`)).toBeVisible();
    await expect(timer.getByRole('group', { name: 'More actions for Rowing' })).toBeHidden();
    expect(requests).toBe(1);
  });
}

test('the Back button and B in the full page return to the start of the step, then to the step before', async ({ page, board }) => {
  const { id } = board.run(...WORKOUT).timer.definition;
  board.run('skip', id);
  board.run('pause', id);
  await page.goto(board.url);
  await page.getByRole('article', { name: 'Rowing' }).focus();
  await page.keyboard.press('Enter');
  const step = () => board.run('status', id).timer.projection;
  expect(step().step.phase).toBe('rest');
  // The step began at most 2 seconds of timer time ago, so Back goes to the step before it, and stays paused.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect.poll(() => step().step.phase).toBe('work');
  expect(step().status).toBe('paused');
  board.run('skip', id);
  await expect.poll(() => step().step.phase).toBe('rest');
  await page.keyboard.press('b');
  await expect.poll(() => step().step.phase).toBe('work');
});

test('a browser without a link can ask to open the board', async ({ page, board }) => {
  board.run(...WORKOUT);
  await page.goto(board.url.split('#')[0]);
  await expect(page.getByRole('heading', { name: /isn’t allowed yet/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use this browser' })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
});

test('the narrow Ring card keeps the workout menu on the controls row', async ({ page, board }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { id } = board.run(...WORKOUT).timer.definition;
  board.run('pause', id);
  await page.addInitScript(() => {
    localStorage.setItem('subset-timer-appearance', JSON.stringify({ family: 'default', mode: 'dark', timerStyle: 'ring' }));
  });
  await page.goto(board.url);
  const card = page.getByRole('article', { name: 'Rowing' });
  await expect(card).toBeVisible();
  const resume = await card.getByRole('button', { name: 'Resume' }).boundingBox();
  const menu = await card.getByRole('button', { name: 'More actions for Rowing' }).boundingBox();
  expect(resume && menu && Math.abs(resume.y + resume.height / 2 - menu.y - menu.height / 2)).toBeLessThan(1);
  expect(menu!.x).toBeGreaterThan(resume!.x);
});

test('the address in the footer says that it is not live yet', async ({ page, board }) => {
  await page.goto(board.url);
  await page.getByText('timer.subset.dev').hover();
  await expect(page.getByText('Not live yet')).toBeVisible();
});
