import { defineConfig, devices } from '@playwright/test';

// The board in a real browser: `subset timer serve` from the built CLI on its own port and made-up data folder.
// Chromium runs by default; `--project firefox` and `--project webkit` need those browsers installed.
export default defineConfig({
  testDir: './test/browser',
  outputDir: './test-results',
  globalSetup: './test/browser/build.ts',
  fullyParallel: true,
  timeout: 15_000,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], browserName: 'firefox' } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], browserName: 'webkit' } }
  ]
});
