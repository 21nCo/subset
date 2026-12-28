// Opens the browser on the board without putting its link in a program's arguments, which every user of
// this computer can read: `open` or `xdg-open` gets the path of a private page that forwards to the link.
import { spawn } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDataDir } from './daemon/paths.mjs';

/** Whether a page's `serve` still runs. Several can serve at once, so only a stopped one's page is a leftover. */
function isRunning(pid) {
  try {
    return pid !== process.pid && process.kill(pid, 0);
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Removes a page, and its folder when nothing else is in it. A link in the folder's place stays. A failure is left to the next start. */
function removePage(folder) {
  try {
    if (!lstatSync(folder).isDirectory()) return;
    rmSync(join(folder, 'open.html'), { force: true });
    rmdirSync(folder);
  } catch {}
}

/** The opening page of one `serve` run, in the data directory. When it cannot open, the printed link is left. */
export function openingPage(dataDir) {
  let folder = null;
  /** Removes this run's page. */
  const remove = () => {
    if (folder) removePage(folder);
  };
  function open(url) {
    try {
      ensureDataDir(dataDir);
      for (const name of readdirSync(dataDir)) {
        const pid = /^open-(\d+)-\w{6}$/.exec(name)?.[1];
        if (pid && !isRunning(Number(pid))) removePage(join(dataDir, name));
      }
      // Always a new folder, with mode 0700.
      folder = mkdtempSync(join(dataDir, `open-${process.pid}-`));
      const page = join(folder, 'open.html');
      writeFileSync(page, `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${url}">\n`, { mode: 0o600, flag: 'wx' });
      const child = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [page], { stdio: 'ignore', detached: true });
      child.on('error', remove);
      child.unref();
    } catch {
      remove();
    }
  }
  return { open, remove };
}
