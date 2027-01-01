import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { removeOpeningPages, writeOpeningPage } from '@subset.dev/local-access/opening-page';
import { ensureDataDir } from './daemon/paths.mjs';
import { pidAlive } from './daemon/lock.mjs';

// The opener gets only the private page path. It has five seconds to report success.
export async function openBrowser(directory, prefix, link, web, signal) {
  try {
    ensureDataDir(directory);
    const entries = await readdir(directory);
    for (const entry of entries) {
      const match = /^(timer-open-(\d+)-)[a-f0-9]{32}$/.exec(entry);
      if (match && !pidAlive(Number(match[2]))) removeOpeningPages(directory, match[1]);
    }
    const page = await writeOpeningPage(directory, prefix, link, web);
    const removePage = () => removeOpeningPages(directory, prefix, link.split('#session=')[1]);
    if (signal.aborted) {
      removePage();
      return false;
    }
    return await new Promise((resolve) => {
      const child = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [page], { stdio: 'ignore', detached: true });
      const done = (opened) => {
        clearTimeout(timeout);
        if (!opened) removePage();
        resolve(opened);
      };
      // A browser that is still starting may read the page after we print the fallback link.
      const timeout = setTimeout(() => resolve(false), 5_000).unref();
      child.once('error', () => done(false));
      child.once('exit', (code) => done(code === 0));
      child.unref();
    }).catch(() => {
      removePage();
      return false;
    });
  } catch {
    return false;
  }
}
