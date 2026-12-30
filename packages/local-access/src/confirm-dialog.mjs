// The system's window that lets a browser in. It is shown by the desktop itself, so no page and no program without a
// hold on the screen can answer it. What it says reaches the window's program as arguments, never as part of a script.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const question = (name, product) => `Allow ${name || 'a browser'} to open ${product}?`;
const text = (name, number, sentence) => `${name || 'It'} shows the code ${number}. Allow it only if you asked for this and see the same code there. ${sentence}`;
// Return and Escape both mean no. `activate` brings the window to the front; without it, it can open behind the browser.
const SCRIPT = `on run argv
  try
    activate
  end try
  set answer to display alert (item 1 of argv) message (item 2 of argv) as warning buttons {"Don’t Allow", "Allow"} default button "Don’t Allow" cancel button "Don’t Allow" giving up after 120
  if gave up of answer then return "late"
  if button returned of answer is "Allow" then return "allow"
  return "no"
end run`;
// What AppleScript answers where no dialog can be shown: no user interaction allowed, or no window server to talk to.
const NO_DESKTOP = /\((?:-1713|-10810|-10827|-600|-609)\)\s*$/;

/** Runs a program and gives its exit code and the start of its output. `code` is null when it could not start or was ended. */
function runProgram(program, args, { signal }) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGTERM' });
    child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(0, 4096); });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(0, 4096); });
    child.on('error', (error) => resolve({ code: null, missing: error.code === 'ENOENT', stdout: '', stderr: '' }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

const clean = (name) => String(name ?? '').replace(/[\p{C}\p{Z}]+/gu, ' ').replace(/[<>&\\]/g, '').trim().slice(0, 60);

/**
 * What the window says, for a program that shows it itself: the question and the text below it, as plain text. Null
 * when the number is none, and then there is nothing to ask.
 */
export function confirmText({ product, sentence, name, number }) {
  if (!/^\d{4}$/.test(number)) return null;
  const shown = clean(name);
  return { question: question(shown, product), message: text(shown, number, sentence) };
}

/**
 * Asks the person at this computer. Everything but a clear "Allow" is 'no', or 'late' after two minutes;
 * 'unavailable' means that no window can be shown here.
 * `name` is the browser's own, or null when it says none. `product` is the program's name, and `sentence` says what the browser can do then.
 * @returns {Promise<'yes' | 'no' | 'late' | 'unavailable'>}
 */
export async function confirmBrowser({ product, sentence, name, number, signal, run = runProgram, platform = process.platform, env = process.env, exists = existsSync }) {
  const shown = confirmText({ product, sentence, name, number });
  if (signal?.aborted || !shown) return 'no';
  const allowed = (result) => !signal?.aborted && result.code === 0;
  if (platform === 'darwin') {
    const result = await run('/usr/bin/osascript', ['-e', SCRIPT, shown.question, shown.message], { signal });
    if (result.missing || (result.code && NO_DESKTOP.test(result.stderr))) return 'unavailable';
    const said = allowed(result) ? result.stdout.trim() : '';
    return said === 'allow' ? 'yes' : said === 'late' ? 'late' : 'no';
  }
  if (platform !== 'linux' || !(env.DISPLAY || env.WAYLAND_DISPLAY)) return 'unavailable';
  let result;
  if (exists('/usr/bin/zenity')) {
    result = await run('/usr/bin/zenity', ['--question', '--no-markup', '--default-cancel', '--timeout=120', `--title=${product}`, `--text=${shown.question}\n\n${shown.message}`, '--ok-label=Allow', '--cancel-label=Don’t Allow'], { signal });
    if (result.code === 5) return 'late';
  } else if (exists('/usr/bin/kdialog')) {
    result = await run('/usr/bin/kdialog', ['--title', product, '--yes-label', 'Allow', '--no-label', 'Don’t Allow', '--warningyesno', `${shown.question}\n\n${shown.message}`], { signal });
  } else return 'unavailable';
  if (result.missing) return 'unavailable';
  return allowed(result) ? 'yes' : 'no';
}
