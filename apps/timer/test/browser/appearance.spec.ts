import { expect, test } from './served.js';

for (const via of ['close button', 'backdrop', 'Escape'] as const) {
  test(`Appearance returns focus to the palette after ${via}`, async ({ page, board }) => {
    await page.goto(board.url);
    const palette = page.getByRole('button', { name: 'Appearance' });
    const dialog = page.getByRole('dialog', { name: 'Appearance' });
    if (via === 'Escape') await palette.press('Enter');
    else await palette.click();
    await expect(dialog).toBeVisible();
    if (via === 'close button') await dialog.getByRole('button', { name: 'Close' }).click();
    else if (via === 'backdrop') await page.mouse.click(16, 80);
    else await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(palette).toBeFocused();
  });
}

test('Appearance and the expanded timer have no focus ring after mouse activation', async ({ page, board }) => {
  board.run('start', '2h', '--name', 'Long run');
  await page.goto(board.url);
  const palette = page.getByRole('button', { name: 'Appearance' });
  await palette.click();
  const dialog = page.getByRole('dialog', { name: 'Appearance' });
  await expect(dialog.getByRole('heading', { name: 'Appearance', exact: true })).toHaveCSS('box-shadow', 'none');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(palette).toBeFocused();
  await expect(palette).toHaveCSS('box-shadow', 'none');
  await page.getByRole('article', { name: 'Long run' }).locator('header').click();
  const full = page.getByRole('region', { name: 'Long run', exact: true });
  await expect(full).toBeFocused();
  await expect(full).toHaveCSS('box-shadow', 'none');
});

test('the keyboard keeps the focus ring in Appearance, on its trigger and on the expanded timer', async ({ page, board }) => {
  board.run('start', '2h', '--name', 'Long run');
  await page.goto(board.url);
  const palette = page.getByRole('button', { name: 'Appearance' });
  await palette.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Appearance' });
  // Native dialogs can focus the heading or the first control, depending on the browser.
  const initialFocus = dialog.locator(':focus');
  await expect(initialFocus).toBeVisible();
  await expect(initialFocus).not.toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Escape');
  await expect(palette).toBeFocused();
  await expect(palette).not.toHaveCSS('box-shadow', 'none');
  await page.getByRole('article', { name: 'Long run' }).press('Enter');
  const full = page.getByRole('region', { name: 'Long run', exact: true });
  await expect(full).toBeFocused();
  await expect(full).not.toHaveCSS('box-shadow', 'none');
});

test('a card and expanded timer have a visible keyboard outline in forced colours', async ({ page, board }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(board.url);
  test.skip(!await page.evaluate(() => matchMedia('(forced-colors: active)').matches), 'This browser does not emulate forced colours');
  board.run('start', '25m', '--name', 'Tea');
  const card = page.getByRole('article', { name: 'Tea' });
  await expect(card).toBeVisible();
  await page.keyboard.press('ArrowRight');
  const full = page.getByRole('region', { name: 'Tea', exact: true });
  await expect(card).toBeFocused();
  await expect.soft(card).toHaveCSS('outline-style', 'solid');
  await expect.soft(card).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('Enter');
  await expect(full).toBeFocused();
  await expect(full).toHaveCSS('outline-style', 'solid');
  await expect(full).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
});
