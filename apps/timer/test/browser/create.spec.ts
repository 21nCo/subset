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
