import { expect, test } from './served.js';

for (const width of [1280, 390]) {
  test(`an open board at ${width} holds its numbers while Timer is stopped and says so after it starts again`, async ({ page, board }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 844 });
    board.run('start', '10m', '--name', 'Tea');
    await page.goto(board.url);
    const card = page.getByRole('article');
    await expect(card).toBeVisible();

    await board.stop();
    await expect(page.getByRole('status').first()).toHaveText('Timer is not answering. Trying again…');
    const held = await card.innerText();
    await page.waitForTimeout(2_500);
    expect(await card.innerText()).toBe(held);

    await board.restart();
    await expect(page.getByRole('heading', { name: /has to be allowed again/ })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/may have been started again\. Your /)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use this browser' })).toBeVisible();
  });
}
