import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** Builds the Timer CLI and its board when the checkout has none. After a change, run `npm run build:timer` first. */
export default function build() {
  if (existsSync(`${root}packages/timer-cli/dist/cli.mjs`) && existsSync(`${root}packages/timer-cli/web/index.html`)) return;
  execFileSync('npm', ['run', 'build:timer'], { cwd: root, stdio: 'inherit' });
}
