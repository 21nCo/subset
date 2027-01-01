// Walks through Timer as a new person does, on a Mac that never had it: node fresh-mac.mjs <part>
//   app     first start, a countdown, quit, start again, quit
//   quiet   processor time of the app while nothing happens
//   board   the board and its event stream while Usage, the other local page, comes and goes
//   name    the same on https://timer.localhost, after the setup that `serve` offers in a terminal
//   end     stops what is left
// The parts use the real /Applications, data folder and ports, so they refuse any computer but a hosted runner. Only
// `board` also runs elsewhere, with a home of its own: FRESH_HOME=<new folder> TIMER_CLI=<cli.mjs> TIMER_PORT= USAGE_PORT=,
// and USAGE_CLI=<cli.mjs> for another Usage than the one built here.
// Links to a board carry its access key. Everything printed goes through `say`, which takes the key out.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../../../../..');
const part = process.argv[2];
const hosted = process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const app = '/Applications/Timer.app';
const cli = process.env.TIMER_CLI && !hosted ? resolve(process.env.TIMER_CLI) : join(app, 'Contents/Resources/timer-cli/dist/cli.mjs');
const usageCli = process.env.USAGE_CLI && !hosted ? resolve(process.env.USAGE_CLI) : join(root, 'packages/usage-cli/dist/cli.mjs');
const helper = join(process.env.RUNNER_TEMP ?? '/nonexistent', 'fresh-mac-helper');
const home = hosted ? homedir() : process.env.FRESH_HOME && resolve(process.env.FRESH_HOME);
const timerPort = hosted ? 4175 : Number(process.env.TIMER_PORT);
const usagePort = hosted ? 4174 : Number(process.env.USAGE_PORT);
const COUNTDOWN = 1200;
/** Ten minutes took 0.05 s of processor time; a fault that woke the menu bar all the time took 0.43 s a minute. */
const QUIET_SECONDS = 60;
const QUIET_LIMIT = 0.1;

const clean = (text) => String(text).replace(/session=[^\s"'&]+/g, 'session=(hidden)');
const say = (text) => console.log(clean(text));
const summary = (result, text) => {
  say(`${result}: ${text}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${result}: ${clean(text)}\n`);
};
const check = (ok, text) => {
  if (!ok) throw new Error(text);
  summary('Shown', text);
};
async function until(test, seconds, what) {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (performance.now() > end) throw new Error(`${what}: not within ${seconds} s`);
    await sleep(100);
  }
}

// A home of its own keeps every file of Timer, Usage and Devroll out of the real one.
const environment = { ...process.env, SUBSET_TIMER_ALERTS: 'off' };
if (!hosted && home) {
  for (const name of Object.keys(environment)) if (/^(XDG_|DEVFN_|DEVROLL_|SUBSET_)/.test(name)) delete environment[name];
  Object.assign(environment, { HOME: home, SUBSET_TIMER_ALERTS: 'off', SUBSET_TIMER_DATA_DIR: join(home, 'timer') });
}
const timer = (...args) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: environment, timeout: 30_000 });
const timers = () => { const answer = JSON.parse(timer('list', '--json')); return (answer.structuredContent ?? answer).timers; };

const appProcess = () => Number(spawnSync('/usr/bin/pgrep', ['-x', 'Timer'], { encoding: 'utf8' }).stdout.split('\n')[0]) || null;
const answers = (port) => fetch(`http://127.0.0.1:${port}/`).then((response) => response.ok, () => false);
const processes = () => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((line) => /Timer\.app|timer-cli/.test(line) && !line.includes('fresh-mac'));

const openWindows = () => execFileSync(helper, ['windows'], { encoding: 'utf8' }).split('\n').filter(Boolean).map((line) => line.split('\t'));
/** The windows this Mac showed before Timer came, which a runner can have of its own. */
const earlier = join(process.env.RUNNER_TEMP ?? '/nonexistent', 'fresh-mac-windows.json');
const newOwners = (windows) => {
  const before = new Set(JSON.parse(readFileSync(earlier, 'utf8')));
  return windows.filter(([number]) => !before.has(number)).map(([, owner]) => owner);
};
const asks = (owner) => /^(SecurityAgent|UserNotificationCenter|coreauthd|universalAccessAuthWarn)$/.test(owner);
/** Ends the walk when macOS asks for a password or a permission. The question about notifications is left as it is. */
function noQuestion(when) {
  const windows = newOwners(openWindows());
  const asking = windows.filter(asks);
  say(`New windows ${when}: ${[...new Set(windows)].join(', ') || 'none'}`);
  if (asking.length) throw new Error(`macOS asks for something ${when}: ${asking.join(', ')}`);
}

async function startApp(which) {
  const began = performance.now();
  execFileSync('/usr/bin/open', [app]);
  const pid = await until(appProcess, 20, `${which}: the app`);
  await until(() => answers(timerPort), 30, `${which}: the board on port ${timerPort}`);
  const seconds = ((performance.now() - began) / 1000).toFixed(1);
  await sleep(3000);
  noQuestion(`after the ${which}`);
  check(appProcess() === pid, `${which}: the app runs and its board answers on port ${timerPort} after ${seconds} s`);
  return pid;
}
async function quitApp(pid, which) {
  execFileSync(helper, ['quit', String(pid)]);
  await until(() => !appProcess(), 15, `${which}: the app is gone`);
  await until(async () => !(await answers(timerPort)), 10, `${which}: port ${timerPort} is free`);
  summary('Shown', `${which}: the app and its board are gone; still running: ${processes().length ? 'the background program that keeps the timers' : 'nothing'}`);
}
/** The countdown runs on by the clock, whether or not the app is open. */
function countdownIsRight(startedAt, when) {
  const walk = timers().find((one) => one.definition.name === 'Walk');
  const expected = COUNTDOWN - (Date.now() - startedAt) / 1000;
  const left = walk?.projection.remainingMs / 1000;
  check(walk?.runtime.status === 'running' && Math.abs(left - expected) < 2, `${when}: the countdown has ${left?.toFixed(1)} s left, ${expected.toFixed(1)} s expected`);
}

async function walkApp() {
  for (const path of [join(home, '.local/share/subset'), join(home, '.local/state/devfn')]) {
    if (existsSync(path)) throw new Error(`Not a fresh Mac: ${path} exists`);
  }
  writeFileSync(earlier, JSON.stringify(openWindows().map(([number]) => number)));
  let pid = await startApp('first start');
  check(timers().length === 0, 'first start: no timers yet');
  timer('start', '20m', '--name', 'Walk', '--no-sound');
  const startedAt = Date.now();
  await sleep(3000);
  countdownIsRight(startedAt, 'first start');
  await quitApp(pid, 'first quit');
  await sleep(3000);
  pid = await startApp('second start');
  countdownIsRight(startedAt, 'second start');
  await quitApp(pid, 'second quit');
  timer('rm', 'Walk');
}

async function walkQuiet() {
  const pid = await startApp('quiet start');
  await sleep(15_000);
  const measure = () => execFileSync(helper, ['cpu', String(pid)], { encoding: 'utf8' }).trim().split(' ').map(Number);
  const [before] = measure();
  await sleep(QUIET_SECONDS * 1000);
  const [after, memory] = measure();
  const text = `${(after - before).toFixed(3)} s of processor time in ${QUIET_SECONDS} quiet seconds (limit ${QUIET_LIMIT} s), ${memory.toFixed(0)} MiB of memory`;
  if (after - before > QUIET_LIMIT) {
    say(spawnSync('/usr/bin/sample', [String(pid), '5'], { encoding: 'utf8' }).stdout.split('\n').slice(0, 100).join('\n'));
    throw new Error(text);
  }
  check(appProcess() === pid, text);
  await quitApp(pid, 'quiet quit');
}

const children = new Set();
async function serve(name) {
  const [program, port] = name === 'Timer' ? [cli, timerPort] : [usageCli, usagePort];
  const child = spawn(process.execPath, [program, 'serve', '--no-open', '--port', String(port)], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { text += data; });
  const link = await until(() => {
    if (child.exitCode !== null) throw new Error(`${name} ended with ${child.exitCode}: ${text}`);
    return /https?:\/\/\S+#session=[\w-]+/.exec(text)?.[0];
  }, 40, `${name}: its link`);
  return { link, address: new URL(link).origin, stop: async () => {
    child.kill('SIGTERM');
    await until(() => child.exitCode !== null || child.signalCode !== null, 15, `${name} stops`);
    children.delete(child);
  } };
}

/** The open board while the other page comes and goes, and while Timer itself starts again. */
async function walkBoard(expected) {
  const { chromium } = await import('playwright');
  let board = await serve('Timer');
  let usage = await serve('Usage');
  check(board.address === expected.timer && usage.address === expected.usage, `side by side: Timer on ${board.address}, Usage on ${usage.address}`);
  // The certificate is checked as for every page: nothing here tells the browser to look away.
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const stream = [];
    const note = (what) => (request) => { if (new URL(request.url()).pathname === '/api/events') stream.push({ at: performance.now(), what: typeof what === 'string' ? what : what(request) }); };
    page.on('request', note('asked'));
    page.on('response', note((response) => `answered ${response.status()}`));
    page.on('requestfinished', note('ended'));
    page.on('requestfailed', note('broken'));
    await page.goto(board.link);
    await until(() => stream.some(({ what }) => what === 'answered 200'), 15, 'the event stream opens');
    const shows = async (where, name, when) => {
      timer('start', '10m', '--name', name, '--no-sound');
      const began = performance.now();
      await where.getByText(name).first().waitFor({ timeout: 15_000 });
      summary('Shown', `${when}: a new countdown is on the open board after ${((performance.now() - began) / 1000).toFixed(2)} s`);
    };
    const during = async (when, work) => {
      const began = performance.now();
      await work();
      await sleep(8000);
      const events = stream.filter(({ at }) => at >= began).map(({ at, what }) => `${what} after ${((at - began) / 1000).toFixed(2)} s`);
      summary('Shown', `${when}: event stream ${events.length ? events.join(', ') : 'not interrupted'}`);
    };
    await shows(page, 'Probe one', 'board just opened');
    await during('Usage stops', () => usage.stop());
    await shows(page, 'Probe two', 'after Usage stopped');
    await during('Usage starts', async () => { usage = await serve('Usage'); });
    await shows(page, 'Probe three', 'after Usage started');
    // A browser is let in for one run of the server only, so the open page stays out and a new link is needed.
    await during('Timer stops and starts', async () => { await board.stop(); board = await serve('Timer'); });
    const again = await browser.newPage();
    await again.goto(board.link);
    await again.getByText('Probe three').first().waitFor({ timeout: 15_000 });
    await shows(again, 'Probe four', 'new link after Timer started again');
  } finally {
    await browser.close();
  }
  await usage.stop();
  await board.stop();
  for (const one of timers()) timer('rm', one.definition.id);
}

/**
 * Answers yes to the question `serve` asks in a terminal, and stops where macOS wants a password.
 * A setup without an end lists the windows while it still runs.
 */
function setUp() {
  const script = `
    set timeout 100
    spawn $env(FRESH_NODE) $env(FRESH_CLI) serve --no-open --port $env(FRESH_PORT)
    expect {
      "(y/n)" { send "y\\r"; exp_continue }
      -nocase -re {password(:| for [^\n]*:)} { exit 97 }
      "Press Ctrl-C to stop" { send "\\003"; expect eof; exit 0 }
      timeout { puts "\\n@windows@"; puts [exec $env(FRESH_HELPER) windows]; exit 98 }
      eof { exit 99 }
    }`;
  const { status, stdout } = spawnSync('/usr/bin/expect', ['-c', script], { encoding: 'utf8', timeout: 120_000, env: { ...environment, FRESH_NODE: process.execPath, FRESH_CLI: cli, FRESH_PORT: String(timerPort), FRESH_HELPER: helper } });
  const [printed, windows = ''] = String(stdout).split('\n@windows@\n');
  const listed = windows.split('\n').filter(Boolean).map((line) => line.split('\t'));
  return { status, printed, asking: status === 98 ? newOwners(listed).filter(asks) : [] };
}
async function walkName() {
  const { status, printed, asking } = setUp();
  if (status === 97 || (status === 98 && asking.length)) {
    const text = `the address without a port: the setup waits for a person's password on this Mac (${status === 97 ? 'asked in the terminal' : `no end after 100 s, ${asking.join(', ')} asks`})`;
    summary('NOT SHOWN', text);
    say(`::warning title=Timer on a fresh Mac::Not shown: ${text}`);
    return;
  }
  if (status === 98) throw new Error(`the setup had no end after 100 s and macOS asks for nothing. Its last lines:\n${printed.split(/\r?\n/).filter((line) => line.trim()).slice(-15).join('\n')}`);
  if (status !== 0) throw new Error(`the setup ended with ${status}`);
  await walkBoard({ timer: 'https://timer.localhost', usage: 'https://usage.localhost' });
}

async function end() {
  const pid = appProcess();
  if (pid) await quitApp(pid, 'end');
  if (existsSync(cli)) timer('daemon', 'stop');
  await sleep(1000);
  check(processes().length === 0, 'end: nothing of Timer is running');
}

const parts = { app: walkApp, quiet: walkQuiet, name: walkName, end, board: () => walkBoard({ timer: `http://127.0.0.1:${timerPort}`, usage: `http://127.0.0.1:${usagePort}` }) };
let started = false;
try {
  if (!parts[part]) throw new Error(`Parts: ${Object.keys(parts).join(', ')}`);
  if (!hosted) {
    if (part !== 'board' || !process.env.TIMER_CLI || !(timerPort > 1024) || !(usagePort > 1024) || !home || existsSync(home)) {
      throw new Error('Only `board` runs outside a hosted runner, with FRESH_HOME (a folder that does not exist yet), TIMER_CLI, TIMER_PORT and USAGE_PORT.');
    }
    mkdirSync(home, { recursive: true, mode: 0o700 });
  }
  started = true;
  await parts[part]();
} catch (error) {
  summary('FAILED', `${part}: ${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill('SIGTERM');
  // On the runner the last step does this, so that a fault leaves its traces until then.
  if (started && !hosted) timer('daemon', 'stop');
}
