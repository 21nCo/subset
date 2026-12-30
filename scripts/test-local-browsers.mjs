// Run with remote-check on Linux. Each engine uses the repo's Playwright version and fixture data.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const cli = require.resolve('@playwright/test/cli');
const engines = ['chromium', 'firefox', 'webkit'];
const run = (command, args, options = {}) => execFileSync(command, args, {
  cwd: repo, stdio: 'inherit', timeout: 600_000, ...options,
});

run(process.execPath, [cli, 'install', '--with-deps', ...engines]);
run('npm', ['run', 'build:usage']);
run('npm', ['run', 'build:timer']);
run(process.execPath, [cli, 'test', '--config=apps/timer/playwright.config.ts', '--workers=2']);
const files = readdirSync(new URL('../apps/usage/browser/', import.meta.url))
  .filter((name) => name.endsWith('.test.mjs')).map((name) => 'apps/usage/browser/' + name);
for (const engine of engines) {
  console.log(`Usage in ${engine}`);
  run(process.execPath, ['--test', '--test-concurrency=2', '--test-timeout=60000', ...files],
    { env: { ...process.env, USAGE_BROWSER: engine } });
}
