import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';

const CLI = fileURLToPath(new URL('../../../../packages/timer-cli/dist/cli.mjs', import.meta.url));

export interface Board {
  /** The page's address with this run's token. */
  url: string;
  /** Runs one Timer command on the made-up data folder; resolves its JSON. */
  run: (...args: string[]) => any;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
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
    const serve = spawn(process.execPath, [CLI, 'serve', '--no-open', '--port', String(await freePort())], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = once(serve, 'exit');
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let text = '';
        serve.stdout.on('data', (chunk) => {
          text += chunk;
          const found = /http:\/\/127\.0\.0\.1:\d+\/#session=[\w-]{43}/.exec(text);
          if (found) resolve(found[0]);
        });
        serve.once('exit', () => reject(new Error('Timer serve ended before it was ready.')));
      });
      await use({ url, run });
    } finally {
      if (serve.exitCode === null) serve.kill('SIGTERM');
      await exited;
      try { execFileSync(process.execPath, [CLI, 'daemon', 'stop'], { env, stdio: 'ignore', timeout: 10_000 }); }
      finally { rmSync(dir, { recursive: true, force: true }); }
    }
  }
});
export { expect } from '@playwright/test';
