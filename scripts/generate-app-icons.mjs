// Writes the Mac app icons (every PNG of an AppIcon.appiconset) from the approved drawings in scripts/app-icons.
// `node scripts/generate-app-icons.mjs` writes the files.
//
// macOS 14 and 15 show an icon file as it is, so the file itself has the usual Mac shape: a rounded tile of 824 in 1024
// with a see-through margin. macOS 26 and later recognise that shape and draw the tile in their own.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const root = new URL('../', import.meta.url);

/** Each app's icon set. The drawings are scripts/app-icons/<app>.svg and <app>-16.svg. */
export const apps = {
  breaks: 'native/breaks/Mac/Assets.xcassets/AppIcon.appiconset',
  screenshot: 'native/screenshot/MacApp/Assets.xcassets/AppIcon.appiconset',
};

const TILE = 824 / 1024;
const RADIUS = 185.4 / 824;
/** Up to this size the simpler 16-cell drawing is used: the 32-cell one has blocks smaller than a pixel. */
const SMALL = 32;

const color = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** Reads a drawing: one square tile and blocks on a whole grid, nothing else. */
export function parseDrawing(svg) {
  const [, grid] = /viewBox="0 0 (\d+) \1"/.exec(svg) ?? [];
  const tile = /<rect width="(\d+)" height="\1" fill="(#[0-9A-F]{6})"\/>/i.exec(svg)?.[2];
  if (!grid || !tile) throw new Error('A drawing needs a square viewBox and a tile that fills it.');
  const blocks = [];
  for (const [, fill, d] of svg.matchAll(/<path fill="(#[0-9A-F]{6})" d="([^"]+)"\/>/gi)) {
    const rects = [...d.matchAll(/M(\d+) (\d+)h(\d+)v(\d+)h-\3z/g)];
    if (rects.map(([text]) => text).join('') !== d) throw new Error(`Not a block path: ${d.slice(0, 40)}`);
    for (const [, x, y, w, h] of rects) blocks.push({ x: +x, y: +y, w: +w, h: +h, color: color(fill) });
  }
  const shapes = svg.match(/<(?!\/|svg|title)[a-z]+/gi)?.length ?? 0;
  if (blocks.length === 0 || shapes !== 1 + (svg.match(/<path /g)?.length ?? 0)) throw new Error('A drawing holds one tile and block paths only.');
  return { grid: +grid, tile: color(tile), blocks };
}

/**
 * The tile's side in pixels: even, so that the drawing sits exactly in the middle. At 16 pixels the exact share would
 * leave 12, too few for the 12 rows of a drawing, so that size has a margin of one pixel.
 */
export const tileSize = (size) => (size === 16 ? 14 : 2 * Math.round((size * TILE) / 2));

/** Where a grid line falls: a whole pixel, the same distance from the middle on both sides. */
export function gridLine(line, grid, size) {
  const fromMiddle = line - grid / 2;
  // The 16-pixel drawing is shown block for pixel.
  const scale = size === grid ? 1 : tileSize(size) / grid;
  return size / 2 + Math.sign(fromMiddle) * Math.round(Math.abs(fromMiddle) * scale);
}

/** How much of a pixel the rounded tile covers, 0 to 1. */
function coverage(px, py, size) {
  const half = tileSize(size) / 2;
  const radius = RADIUS * 2 * half;
  // Only the pixels at the four corners are partly covered.
  const far = (value) => Math.max(Math.abs(value - size / 2), Math.abs(value + 1 - size / 2));
  if (far(px) > half || far(py) > half) return 0;
  if (far(px) <= half - radius || far(py) <= half - radius) return 1;
  const steps = 8;
  let inside = 0;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < steps; j++) {
      const x = Math.abs(px + (i + 0.5) / steps - size / 2);
      const y = Math.abs(py + (j + 0.5) / steps - size / 2);
      if (x > half || y > half) continue;
      const cx = x - (half - radius);
      const cy = y - (half - radius);
      if (cx <= 0 || cy <= 0 || cx * cx + cy * cy <= radius * radius) inside++;
    }
  }
  return inside / (steps * steps);
}

/** The icon's RGBA pixels at `size`. */
export function render(drawing, size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = Math.round(coverage(x, y, size) * 255);
      if (alpha > 0) pixels.set([...drawing.tile, alpha], (y * size + x) * 4);
    }
  }
  for (const block of drawing.blocks) {
    const line = (value) => gridLine(value, drawing.grid, size);
    for (let y = line(block.y); y < line(block.y + block.h); y++) {
      for (let x = line(block.x); x < line(block.x + block.w); x++) pixels.set(block.color, (y * size + x) * 4);
    }
  }
  return pixels;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (data) => {
  let c = 0xffffffff;
  for (const byte of data) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An sRGB PNG without row filters. */
export function encodePng(pixels, size) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) pixels.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('sRGB', Buffer.from([0])), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Reads back a PNG that `encodePng` wrote. Compressed bytes can differ between Node versions; the pixels cannot. */
export function decodePng(png) {
  let size = 0;
  const data = [];
  for (let at = SIGNATURE.length; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') size = body.readUInt32BE(0);
    if (type === 'IDAT') data.push(body);
    at += length + 12;
  }
  const rows = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) rows.copy(pixels, y * size * 4, y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1));
  return { size, pixels };
}

/** Every file of an app's icon set, as its Contents.json names them. */
export async function iconFiles(app) {
  const read = async (name) => parseDrawing(await readFile(new URL(`scripts/app-icons/${name}.svg`, root), 'utf8'));
  const [full, small] = await Promise.all([read(app), read(`${app}-16`)]);
  const { images } = JSON.parse(await readFile(new URL(`${apps[app]}/Contents.json`, root), 'utf8'));
  return images.map(({ filename, size: points, scale }) => {
    const size = Number.parseInt(points, 10) * Number.parseInt(scale, 10);
    return { path: `${apps[app]}/${filename}`, size, pixels: render(size <= SMALL ? small : full, size) };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const app of Object.keys(apps)) {
    for (const { path, size, pixels } of await iconFiles(app)) await writeFile(new URL(path, root), encodePng(pixels, size));
  }
}
