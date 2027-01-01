import { expect, test } from './served.js';

for (const [size, width] of [['desktop', 1280], ['phone', 390]] as const) {
  test(`New timer keeps the mode order and creates a countdown on ${size}`, async ({ page, board }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(board.url);
    await page.locator('header').getByRole('button', { name: 'New timer', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New timer' });
    const modes = dialog.getByRole('group', { name: 'Create from' });
    const radios = modes.getByRole('radio');
    await expect(radios).toHaveCount(4);
    for (const [index, name] of ['Preset', 'Duration', 'Stopwatch', 'Intervals'].entries()) {
      await expect(radios.nth(index)).toHaveAccessibleName(name);
    }
    const rows = await radios.evaluateAll((inputs) => inputs.map((input) => input.getBoundingClientRect().top));
    expect(rows.slice(0, 3)).toEqual([rows[0], rows[0], rows[0]]);
    if (size === 'phone') expect(rows[3]).toBeGreaterThan(rows[2]);
    else expect(rows[3]).toBe(rows[2]);

    await modes.getByRole('radio', { name: 'Duration' }).click();
    await dialog.getByRole('textbox', { name: 'Duration' }).fill('10:00');
    await dialog.getByRole('textbox', { name: 'Name (optional)' }).fill('Practice');
    await dialog.getByRole('button', { name: 'Add timer' }).click();
    await expect(page.getByRole('article', { name: 'Practice' })).toBeVisible();
  });
}

test('a refused creation says why inside the window and keeps what was typed', async ({ page, board }) => {
  const message = 'There are already 50 timers.';
  await page.route('**/api/ops/create', (route) => route.fulfill({ status: 409, json: { error: { code: 'limit_reached', message } } }));
  await page.goto(board.url);
  const open = page.locator('header').getByRole('button', { name: 'New timer', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'New timer' });
  await dialog.getByRole('radio', { name: 'Duration' }).click();
  await dialog.getByRole('textbox', { name: 'Duration' }).fill('12:34');
  await dialog.getByRole('textbox', { name: 'Name (optional)' }).fill('Practice');
  await dialog.getByRole('button', { name: 'Add timer' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(`Create failed: ${message}`);
  await expect(dialog.getByRole('textbox', { name: 'Duration' })).toHaveValue('12:34');
  await expect(dialog.getByRole('textbox', { name: 'Name (optional)' })).toHaveValue('Practice');
  await page.unroute('**/api/ops/create');
  await dialog.getByRole('button', { name: 'Add timer' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('article', { name: 'Practice' })).toBeVisible();
  // One that was given up leaves no message behind.
  await page.route('**/api/ops/create', (route) => route.fulfill({ status: 409, json: { error: { code: 'limit_reached', message } } }));
  await open.click();
  await dialog.getByRole('button', { name: 'Add timer' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByText(message)).toHaveCount(0);
});

test('a slow creation leaves a reopened dialog and its name alone', async ({ page, board }) => {
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/ops/create', async (route) => {
    requested.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await page.goto(board.url);
    const open = page.locator('header').getByRole('button', { name: 'New timer', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'New timer' });
    const name = dialog.getByRole('textbox', { name: 'Name (optional)' });
    await name.fill('First timer');
    const add = dialog.getByRole('button', { name: 'Add timer' });
    await add.click();
    await requested.promise;
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await open.click();
    await name.fill('Second timer');
    release.resolve();
    await expect(page.getByRole('article', { name: 'First timer' })).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(add).toBeEnabled();
    await expect(name).toHaveValue('Second timer');
  } finally { release.resolve(); }
});
