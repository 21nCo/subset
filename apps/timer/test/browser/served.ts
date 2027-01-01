import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';
import { freePort, startOnFreePort } from '../../../../scripts/fixtures/serve-on-free-port.mjs';

const CLI = fileURLToPath(new URL('../../../../packages/timer-cli/dist/cli.mjs', import.meta.url));

export interface Board {
  /** A one-time link to this test's board. */
  url: string;
  /** Runs one Timer command on the made-up data folder; resolves its JSON. */
  run: (...args: string[]) => any;
  /** Stops `serve`; the daemon and its timers go on. */
  stop: () => Promise<void>;
  /** Starts `serve` again on the same port, as a new run that knows none of the earlier browsers. */
  restart: () => Promise<void>;
}

/** A board that is started as the Timer Mac app starts it: the test gives out its links and answers its windows. */
export interface AppBoard extends Pick<Board, 'run'> {
  /** The board's plain address. */
  address: string;
  /** A new one-time link. */
  link: () => Promise<string>;
  /** Allows every browser that asks from now on. */
  allow: () => void;
  /** How many windows were answered. */
  allowed: () => number;
}

/** A made-up data folder and the Timer command on it; `remove` also stops its daemon. */
function madeUpFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'stb-'));
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home,
    SUBSET_TIMER_DATA_DIR: join(dir, 'data'), SUBSET_TIMER_ALERTS: 'off' };
  return {
    env,
    run: (...args: string[]) => JSON.parse(execFileSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' })),
    remove() {
      try { execFileSync(process.execPath, [CLI, 'daemon', 'stop'], { env, stdio: 'ignore', timeout: 10_000 }); }
      finally { rmSync(dir, { recursive: true, force: true }); }
    }
  };
}

/** Each test gets its own daemon, data folder and `serve`, all stopped and removed after it. */
export const test = base.extend<{ board: Board; appBoard: AppBoard }>({
  board: async ({}, use) => {
    const { env, run, remove } = madeUpFolder();
    let serve: Awaited<ReturnType<typeof startOnFreePort>> | undefined;
    let again: ChildProcess | undefined;
    const stop = async () => {
      if (again) {
        const gone = once(again, 'exit');
        if (again.kill('SIGTERM')) await gone;
        again = undefined;
      } else await serve?.stop();
    };
    try {
      serve = await startOnFreePort((port: number) =>
        spawn(process.execPath, [CLI, 'serve', '--no-open', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
      const restart = async () => {
        again = spawn(process.execPath, [CLI, 'serve', '--no-open', '--port', String(serve!.port)], { env, stdio: ['ignore', 'pipe', 'ignore'] });
        await once(again.stdout!, 'data');
      };
      await use({ url: serve.link, run, stop, restart });
    } finally {
      await stop();
      remove();
    }
  },
  appBoard: async ({}, use) => {
    const { env, run, remove } = madeUpFolder();
    const serve = spawn(process.execPath, [CLI, 'serve', '--json', '--app-channel', '--port', String(await freePort())], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const gone = once(serve, 'exit');
    try {
      const send = (message: object) => serve.stdin.write(`${JSON.stringify(message)}\n`);
      const ready = Promise.withResolvers<string>();
      const links: Array<(url: string) => void> = [];
      const windows: string[] = [];
      let allowing = false;
      let allowed = 0;
      const answer = () => { for (const id of allowing ? windows.splice(0) : []) { allowed += 1; send({ answer: 'yes', id }); } };
      createInterface(serve.stdout).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.ready) ready.resolve(message.address);
        if (message.url) links.shift()?.(message.url);
        if (message.confirm) { windows.push(message.confirm.id); answer(); }
      });
      await use({
        address: await ready.promise, run,
        link: () => new Promise((resolve) => { links.push(resolve); send({ open: true }); }),
        allow: () => { allowing = true; answer(); },
        allowed: () => allowed
      });
    } finally {
      serve.stdin.end();
      await gone;
      remove();
    }
  }
});
export { expect } from '@playwright/test';
