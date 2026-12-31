import { readFileSync } from 'node:fs';
import { expect, test } from './served.js';

const BOARD = readFileSync(new URL('../../../../packages/timer-cli/mcp-app/board.html', import.meta.url), 'utf8');

// A host that stays inline and gives the frame every height the view reports, as the MCP Apps specification describes.
for (const width of [1280, 390]) {
  test(`an expanded timer with the create form open settles on one frame height at ${width}`, async ({ page, board }) => {
    await page.setViewportSize({ width, height: 844 });
    board.run('start', '10m', '--name', 'Tea');
    await page.evaluate(({ html, result }) => {
      const heights: number[] = ((window as any).heights = []);
      const frame = document.createElement('iframe');
      frame.style.cssText = 'width: 100%; height: 500px; border: 0';
      window.addEventListener('message', ({ data }) => {
        const reply = (value: unknown) => frame.contentWindow!.postMessage({ jsonrpc: '2.0', id: data.id, result: value }, '*');
        if (data.method === 'ui/initialize') reply({ protocolVersion: '2026-01-26', hostInfo: { name: 'test-host', version: '1.0.0' }, hostCapabilities: { serverTools: {} }, hostContext: { theme: 'light' } });
        else if (data.method === 'tools/call') reply({ content: [], structuredContent: result });
        else if (data.method === 'ui/notifications/initialized') frame.contentWindow!.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: result } }, '*');
        else if (data.method === 'ui/notifications/size-changed') {
          heights.push(data.params.height);
          frame.style.height = `${data.params.height}px`;
        }
      });
      frame.srcdoc = html;
      document.body.append(frame);
    }, { html: BOARD, result: board.run('list').structuredContent });

    const view = page.frameLocator('iframe');
    await view.getByRole('button', { name: 'New timer' }).click();
    await view.getByLabel('Name (optional)').fill('Kept');
    await view.getByRole('article', { name: 'Tea' }).locator('header').click();
    await expect(view.getByRole('button', { name: 'Back to all timers' })).toBeVisible();
    await page.waitForTimeout(2_000);
    const settled = await page.evaluate(() => (window as any).heights.at(-1));
    await page.waitForTimeout(1_000);
    expect(await page.evaluate(() => (window as any).heights.at(-1))).toBe(settled);

    // What was typed is still there afterwards.
    await view.getByRole('button', { name: 'Back to all timers' }).click();
    await expect(view.getByLabel('Name (optional)')).toHaveValue('Kept');
  });
}
