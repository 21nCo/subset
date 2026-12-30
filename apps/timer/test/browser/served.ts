import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';
import { startOnFreePort } from '../../../../scripts/fixtures/serve-on-free-port.mjs';

const CLI = fileURLToPath(new URL('../../../../packages/timer-cli/dist/cli.mjs', import.meta.url));

export interface Board {
  /** A one-time link to this test's board. */
  url: string;
  /** Runs one Timer command on the made-up data folder; resolves its JSON. */
  run: (...args: string[]) => any;
}

/** Each test gets its own daemon, data folder and `serve`, all stopped and removed after it. */
export const test = base.extend<{ board: Board }>({
  board: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'stb-'));
    const home = join(dir, 'home');
    mkdirSync(home);
    const env = { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home,
      SUBSET_TIMER_DATA_DIR: join(dir, 'data'), SUBSET_TIMER_ALERTS: 'off' };
    const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' }));
    let serve: Awaited<ReturnType<typeof startOnFreePort>> | undefined;
    try {
      serve = await startOnFreePort((port: number) =>
        spawn(process.execPath, [CLI, 'serve', '--no-open', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
      await use({ url: serve.link, run });
    } finally {
      await serve?.stop();
      try { execFileSync(process.execPath, [CLI, 'daemon', 'stop'], { env, stdio: 'ignore', timeout: 10_000 }); }
      finally { rmSync(dir, { recursive: true, force: true }); }
    }
  }
});
export { expect } from '@playwright/test';
