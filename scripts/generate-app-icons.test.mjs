import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { apps, decodePng, encodePng, gridLine, iconFiles, parseDrawing, render, tileSize } from './generate-app-icons.mjs';

const root = new URL('../', import.meta.url);
const pixel = (pixels, size, x, y) => [...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];

for (const app of Object.keys(apps)) {
  test(`${app}: the committed icon files are the ones its drawings make`, async () => {
    const files = await iconFiles(app);
    assert.deepEqual(files.map(({ size }) => size), [16, 32, 32, 64, 128, 256, 256, 512, 512, 1024]);
    for (const { path, size, pixels } of files) {
      const saved = decodePng(await readFile(new URL(path, root)));
      assert.equal(saved.size, size, path);
      assert.ok(saved.pixels.equals(pixels), `${path} differs; run node scripts/generate-app-icons.mjs`);
    }
  });

  test(`${app}: each size is a rounded tile with a clear margin and sharp blocks`, async () => {
    for (const { path, size, pixels } of await iconFiles(app)) {
      const drawing = parseDrawing(await readFile(new URL(`scripts/app-icons/${app}${size <= 32 ? '-16' : ''}.svg`, root), 'utf8'));
      const margin = (size - tileSize(size)) / 2;
      const colors = new Set([drawing.tile, ...drawing.blocks.map(({ color }) => color)].map(String));
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const [r, g, b, a] = pixel(pixels, size, x, y);
          const outside = Math.min(x, y, size - 1 - x, size - 1 - y) < margin;
          if (outside) assert.equal(a, 0, `${path}: ${x},${y} is in the margin`);
          // No mixed colour: a blurred block edge would have one.
          if (a > 0) assert.ok(colors.has(String([r, g, b])), `${path}: ${x},${y}`);
        }
      }
      assert.equal(pixel(pixels, size, margin, margin)[3] < 255, true, `${path}: rounded corner`);
      assert.equal(pixel(pixels, size, size / 2, margin)[3], 255, `${path}: straight edge`);
    }
  });
}

test('the tile has the usual share of the canvas and grid lines mirror around the middle', () => {
  assert.equal(tileSize(1024), 824);
  assert.equal(tileSize(16), 14);
  for (const [grid, size] of [[32, 1024], [32, 64], [16, 32], [16, 16]]) {
    for (let line = 0; line <= grid; line++) assert.equal(gridLine(line, grid, size) + gridLine(grid - line, grid, size), size);
  }
  // The 16-pixel drawing is shown block for pixel.
  for (let line = 0; line <= 16; line++) assert.equal(gridLine(line, 16, 16), line);
});

test('PNG files read back as written, and other drawings are refused', () => {
  const drawing = parseDrawing('<svg viewBox="0 0 16 16"><rect width="16" height="16" fill="#161616"/><path fill="#ECECE7" d="M3 2h10v1h-10z"/></svg>');
  const pixels = render(drawing, 32);
  assert.ok(decodePng(encodePng(pixels, 32)).pixels.equals(pixels));
  assert.throws(() => parseDrawing('<svg viewBox="0 0 16 16"><rect width="16" height="16" fill="#161616"/><path fill="#ECECE7" d="M3 2l4 4z"/></svg>'), /Not a block path/);
  assert.throws(() => parseDrawing('<svg viewBox="0 0 16 16"><rect width="16" height="16" fill="#161616"/><circle r="4"/><path fill="#ECECE7" d="M3 2h10v1h-10z"/></svg>'), /one tile/);
});
