// The page that `serve` gives to `open` or `xdg-open`. Every user of this computer can read a program's
// arguments, so they hold only the path of a private page, which forwards the browser to the one-time link.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

/** Each page has its own folder, named after its code's digest, so the server can find a page another `serve` wrote. */
const folderFor = (directory, prefix, nonce) => join(directory, prefix + createHash('sha256').update(nonce).digest('hex').slice(0, 32));

/**
 * Writes the page for a link and returns its path. A name that exists, a symbolic link too, is an error, and so
 * is a directory that is not private: one in the folder `web`, whose files the server gives to anyone, or any on Windows.
 */
export async function writeOpeningPage(directory, prefix, link, web) {
  if (process.platform === 'win32' || `${await realpath(directory)}${sep}`.startsWith(`${await realpath(web)}${sep}`)) throw new Error('The folder is not private.');
  const folder = folderFor(directory, prefix, link.split('#session=')[1]);
  await mkdir(folder, { mode: 0o700 });
  const page = join(folder, 'open.html');
  await writeFile(page, `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${link}">\n`, { mode: 0o600, flag: 'wx' });
  return page;
}

/** Removes a page, and its folder when nothing else is in it. A link in the folder's place stays. */
function removePage(folder) {
  try {
    if (!lstatSync(folder).isDirectory()) return;
    rmSync(join(folder, 'open.html'), { force: true });
    rmdirSync(folder);
  } catch { /* The next start tries again. */ }
}

/** Removes the page of a code, or without one every page in the directory. */
export function removeOpeningPages(directory, prefix, nonce) {
  if (nonce) { removePage(folderFor(directory, prefix, nonce)); return; }
  try {
    for (const name of readdirSync(directory)) {
      if (name.startsWith(prefix) && /^[0-9a-f]{32}$/.test(name.slice(prefix.length))) removePage(join(directory, name));
    }
  } catch { /* The next start tries again. */ }
}
