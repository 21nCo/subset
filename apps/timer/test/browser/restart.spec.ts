import { expect, test } from './served.js';

for (const width of [1280, 390]) {
  test(`an open board at ${width} holds its numbers while Timer is stopped and says so after it starts again`, async ({ page, board }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 844 });
    board.run('start', '10m', '--name', 'Tea');
    await page.goto(board.url);
    const card = page.getByRole('article');
    await expect(card).toBeVisible();

    const stopping = Date.now();
    await board.stop();
    await expect(page.getByRole('status').first()).toHaveText('Timer is not answering. Trying again…');
    const held = await card.innerText();
    await page.waitForTimeout(2_500);
    expect(await card.innerText()).toBe(held);
    // The time beside the numbers is the moment they stand at, not the last change Timer reported.
    const stoodAt = Date.parse((await page.locator('.observed time').getAttribute('datetime'))!);
    expect(stoodAt).toBeGreaterThanOrEqual(stopping);
    expect(stoodAt).toBeLessThanOrEqual(Date.now() - 2_500);

    await card.locator('header').click();
    await expect(page.getByRole('region', { name: 'Tea', exact: true })).toBeVisible();
    const expandedTime = page.locator('.observed time:visible');
    await expect(expandedTime).toHaveAttribute('datetime', new Date(stoodAt).toISOString());
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    await board.restart();
    await expect(page.getByRole('heading', { name: /has to be allowed again/ })).toBeVisible({ timeout: 20_000 });
    const computer = process.platform === 'darwin' ? 'your Mac' : 'your computer';
    await expect(page.getByText('Subset Timer no longer knows')).toHaveText(`Subset Timer no longer knows this browser. It may have been started again. Press the button, then choose Allow when ${computer} asks. After that, this browser can show and change your timers.`);
    await expect(page.getByRole('button', { name: 'Use this browser' })).toBeVisible();
  });
}
