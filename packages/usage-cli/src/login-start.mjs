// "Start when you log in", macOS only: a LaunchAgent of the person's own that runs `serve --no-open` at the next login.
// It starts a small program named "Subset Usage" in the data folder, because macOS lists login items by that name.
// Nothing is loaded or stopped now: Usage is running while the switch is used, and only one may run.
// Nothing else depends on this file.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, sep } from 'node:path';

const MARK = 'Written by Subset Usage. Its Settings turn this off.';
const START = '# start: ';
export const needsInstall = 'Install Subset Usage first with npm install -g @subset.dev/usage, then start it with subset-usage.';
export const notOurs = 'There is already another file for the login start of Subset Usage. Remove it from the LaunchAgents folder first.';

const escape = (value) => value.replace(/[&<>]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[sign]);
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const isFile = (path) => stat(path).then((info) => info.isFile(), () => false);
const same = async (path, target) => await realpath(path).catch(() => null) === target;

/** A folder that is gone after a clean-up or belongs to one run only. */
const passing = (path) => /\/_npx\/|\/_cacache\/|\/fnm_multishells\/|\/node_modules\/\.bin(?:\/|$)/.test(`${path}/`)
  || ['/tmp', '/private/tmp', '/private/var/folders', '/var/folders', tmpdir()].some((folder) => `${path}/`.startsWith(folder.endsWith(sep) ? folder : folder + sep));

/**
 * `programs` is a private folder of this configuration for the program that is started. `program` is the Node that runs now, `script` the real path of this program's file and `started` how it was called.
 * `settings` are the variables of this configuration (data folder, profiles file, port); no other variable is written.
 */
export function createLoginStart({ programs, label = 'dev.subset.usage', folder = join(homedir(), 'Library/LaunchAgents'), program = process.execPath, script, started = process.argv[1], settings = {},
  path = process.env.PATH ?? '', platform = process.platform, uid = process.getuid?.(), temporary = passing }) {
  const file = join(folder, `${label}.plist`);
  const starter = join(programs, 'Subset Usage');
  const supported = platform === 'darwin';
  const wanted = Object.entries(settings).filter(([, value]) => typeof value === 'string' && value);

  /** A file's text when it is ours, null when there is none. Anything else is an error. */
  async function ours(path) {
    let info;
    try { info = await lstat(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const text = info.isFile() && info.uid === uid && info.size < 65_536 ? await readFile(path, 'utf8') : '';
    if (!text.includes(MARK)) throw new Error(notOurs);
    return text;
  }
  /** What the program starts: `[node, script, variables]`, or null. */
  function startOf(text) {
    try {
      const value = JSON.parse(text.split('\n').find((line) => line.startsWith(START)).slice(START.length));
      return Array.isArray(value) && value.length === 3 ? value : null;
    } catch { return null; }
  }
  /** `on`, or `moved` when what it starts is gone or it starts Usage with other files than this one, or null when it is off. */
  async function status() {
    const item = await ours(file);
    if (item === null) return null;
    const start = item === itemText() && startOf(await ours(starter) ?? '');
    return start && await isFile(start[0]) && await isFile(start[1]) && JSON.stringify(start[2]) === JSON.stringify(wanted) ? 'on' : 'moved';
  }
  // An update replaces versioned folders, such as Homebrew's Cellar. A link on the PATH to the same file stays.
  async function lasting(target, name) {
    const folders = path.split(delimiter).filter((item) => isAbsolute(item) && !temporary(item));
    for (const candidate of folders.map((item) => join(item, name))) if (await same(candidate, target)) return candidate;
    return target;
  }
  async function starterText() {
    const code = await realpath(script);
    const node = await lasting(await realpath(program), 'node');
    const own = started && isAbsolute(started) && !temporary(started) && await same(started, code) ? started : await lasting(code, basename(started ?? 'subset-usage'));
    // Usage starts codex, claude and amp by name, and a login item gets a PATH without them.
    const folders = path.split(delimiter).filter((item) => isAbsolute(item) && !temporary(item));
    const env = [...wanted, ['PATH', [...new Set([...folders, dirname(node), '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(delimiter)]];
    for (const value of [node, own, ...env.flat()]) if (/[\x00-\x1f\x7f]/.test(value)) throw new Error('A path has a character that cannot be written.');
    return ['#!/bin/sh', `# ${MARK}`, START + JSON.stringify([node, own, wanted]),
      ...env.map(([name, value]) => `export ${name}=${quote(value)}`), `exec ${quote(node)} ${quote(own)} serve --no-open`, ''].join('\n');
  }
  // The output holds the one-time link, so it goes nowhere.
  const itemText = () => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${MARK} -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escape(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escape(starter)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>/dev/null</string>
  <key>StandardErrorPath</key>
  <string>/dev/null</string>
</dict>
</plist>
`;
  async function replace(path, content, mode, still) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const info = await stat(dirname(path));
    if (info.uid !== uid || info.mode & 0o022) throw new Error(`Others can change the folder ${dirname(path)}.`);
    const next = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
    still?.();
    try { await writeFile(next, content, { mode, flag: 'wx' }); await rename(next, path); }
    finally { await rm(next, { force: true }).catch(() => {}); }
  }
  // The program first: the item never names one that is not there.
  async function write(still) {
    await replace(starter, await starterText(), 0o700, still);
    await replace(file, itemText(), 0o600);
  }
  // Turning it on writes two files. Changes take turns, so the last one asked for is the one that counts.
  let last = Promise.resolve();
  const inTurn = (change) => (still) => {
    const turn = last.then(() => change(still));
    last = turn.catch(() => {});
    return turn;
  };
  const temporaryInstall = async () => temporary(await realpath(script).catch(() => script)) || temporary(script);

  async function state() {
    if (!supported) return { supported, on: false, reason: 'platform' };
    const now = await status().catch(() => null);
    if (now === 'on') return { supported, on: true };
    if (await temporaryInstall()) return { supported, on: false, reason: 'npx' };
    return { supported, on: false, ...(now ? { reason: now } : {}) };
  }
  return {
    state,
    enable: inTurn(async (still) => {
      if (!supported) throw new Error(needsInstall);
      if (await temporaryInstall()) throw new Error(needsInstall);
      await ours(file);
      await ours(starter);
      await write(still);
      return state();
    }),
    disable: inTurn(async (still) => {
      for (const path of supported ? [file, starter] : []) if (await ours(path) !== null) {
        still?.();
        await rm(path, { force: true });
        still = undefined;
      }
      return state();
    }),
    /** At a start: a file of ours for this same configuration follows a program that moved with an update. */
    repair: inTurn(async () => {
      if (!supported || await temporaryInstall()) return;
      if (await status().catch(() => null) !== 'moved') return;
      const start = startOf(await ours(starter).catch(() => null) ?? '');
      if (await ours(file) === itemText() && start && JSON.stringify(start[2]) === JSON.stringify(wanted)) await write();
    }),
  };
}
