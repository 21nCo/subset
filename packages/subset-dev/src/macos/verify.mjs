// Proves that an app bundle is a Subset app before `subset install` puts it in place (SET-230). The checks run on the
// staged copy in the destination folder, in this order, and the first that fails names itself:
//   signature        codesign --verify --deep --strict accepts the bundle
//   team             the same codesign finds that it meets the Developer ID requirement: signed as this bundle ID with a
//                    Developer ID certificate Apple issued to 21n's team, SAZVPX4CAA
//   notarization     spctl --assess --type execute accepts it, as a notarized Developer ID app
//   bundle ID        Info.plist's CFBundleIdentifier is the feed's bundleId
//   version          its CFBundleShortVersionString is the channel's version (and, for a beta, CFBundleVersion its build)
//   macOS version    its LSMinimumSystemVersion is not above the running macOS
// Signature, team and notarization come from the tools, never from parsing the binary. verifyInstalled() checks the
// signature and team of an installed app before `subset update` or `subset uninstall` quits it or moves it to the Trash.
import { spawn } from 'node:child_process';
import process from 'node:process';
import { readInfoPlist } from './apps.mjs';

export const TEAM_ID = 'SAZVPX4CAA';
/**
 * The code requirement of the Subset team's Developer ID: a Developer ID Application certificate (leaf marker
 * 1.2.840.113635.100.6.1.13) issued by Apple's Developer ID CA (intermediate marker 1.2.840.113635.100.6.2.6) to the
 * team. An ad-hoc signature can claim any TeamIdentifier (codesign --team-identifier), so the team alone is not enough.
 */
export const DEVELOPER_ID_REQUIREMENT = `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "${TEAM_ID}"`;
/** The requirement of one Subset app: that certificate, and `bundleId` (from a validated feed) as signing identifier. */
export const appRequirement = (bundleId) => `identifier "${bundleId}" and ${DEVELOPER_ID_REQUIREMENT}`;
// codesign --verify exits with this when the signature is valid but does not meet the requirement.
const REQUIREMENT_NOT_MET = 3;
/** The tools the checks ask. Tests replace them with stand-ins. */
export const VERIFY_TOOLS = Object.freeze({
  codesign: '/usr/bin/codesign',
  spctl: '/usr/sbin/spctl',
  plutil: '/usr/bin/plutil',
  swVers: '/usr/bin/sw_vers'
});
const TOOL_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const KILL_AFTER_MS = 5000;
const GROUP_POLL_MS = 50;

/** A check refused the app: `check` names it (signature, team, notarization, bundle ID, version, macOS version). */
export class VerificationError extends Error {
  constructor(check, message) {
    super(message);
    this.check = check;
  }
}

/**
 * Runs a tool without a shell and resolves { code, signal, stdout, stderr } whatever its exit status (code null when
 * it was stopped). Rejects only when it cannot be started, or when `signal` (an AbortSignal) aborts it, and then only
 * once the tool and the processes it started have exited.
 *
 * The tool runs in its own process group, so a Ctrl-C at the terminal (a signal to the whole foreground group) reaches
 * only this process, which decides what to stop: on abort, or after `timeout` ms, it sends SIGTERM to the tool's group
 * and SIGKILL KILL_AFTER_MS later, so no cleanup races a tool, or a process it started, still writing files. A tool
 * that writes more than MAX_OUTPUT_BYTES is stopped the same way, and its stderr ends with why. A stopped tool settles
 * only once its process group is empty (kill(-group, 0) fails with ESRCH): the end of its output is not proof of that,
 * since a process it started may hold none of it. The group is signalled even when the tool itself has already exited.
 * KILL_AFTER_MS after the SIGKILL, it settles anyway, letting go of a process that left the group but still holds the
 * output, or of one that has not died yet (its stderr then says so), so a cleanup never waits forever. A tool that
 * exits by itself settles as soon as its output ends.
 */
export function runTool(file, args, { signal, timeout = TOOL_TIMEOUT_MS } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    // Nothing is typed into a tool (hdiutil would otherwise wait for an answer to a licence prompt).
    const child = spawn(file, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const output = { stdout: '', stderr: '' };
    let stopping;
    let killer;
    let poller;
    let closed;
    let givenUp = false;
    let settled = false;
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    const kill = (name) => {
      try {
        process.kill(-child.pid, name);
      } catch {
        // The tool left its group; signal it alone, but never a pid that is no longer its own.
        if (!exited()) child.kill(name);
      }
    };
    // Whether no process is left in the tool's group. EPERM means one is, though it cannot be signalled.
    const groupGone = () => {
      try {
        process.kill(-child.pid, 0);
        return false;
      } catch (error) {
        return error.code === 'ESRCH';
      }
    };
    const settle = (error, code, exitSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killer);
      clearInterval(poller);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(signal.reason);
      if (error) return reject(error);
      // A tool stopped for taking too long or writing too much failed, and says why as its last line.
      let stderr = output.stderr;
      if (stopping) stderr += `\nstopped: ${stopping}`;
      if (givenUp && !(closed && groupGone())) stderr += '\nstopped: a process it started did not exit';
      resolve({ code: stopping ? null : code, signal: exitSignal, stdout: output.stdout, stderr });
    };
    // A stopped tool settles once its output has ended and its group is empty, or once the grace after SIGKILL ends.
    const finish = () => {
      if (givenUp || (closed && groupGone())) settle(undefined, closed?.code ?? null, closed?.exitSignal ?? null);
    };
    const stop = (reason) => {
      if (stopping || settled || child.pid === undefined) return;
      stopping = reason;
      kill('SIGTERM');
      poller = setInterval(finish, GROUP_POLL_MS);
      killer = setTimeout(() => {
        kill('SIGKILL');
        killer = setTimeout(() => {
          givenUp = true;
          child.stdout.destroy();
          child.stderr.destroy();
          finish();
        }, KILL_AFTER_MS);
      }, KILL_AFTER_MS);
    };
    const onAbort = () => stop('abort');
    const timer = setTimeout(() => stop(`it did not finish in ${timeout / 1000} seconds`), timeout);
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8');
      child[name].on('data', (chunk) => {
        output[name] += chunk;
        if (output[name].length > MAX_OUTPUT_BYTES) stop(`it wrote more than ${MAX_OUTPUT_BYTES} bytes`);
      });
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    child.once('error', (error) => settle(error));
    child.once('close', (code, exitSignal) => {
      closed = { code, exitSignal };
      if (stopping) finish();
      else settle(undefined, code, exitSignal);
    });
  });
}

/** Compares two decimal numbers of any size exactly (e.g. builds): -1, 0 or 1. Each must match ^\d+$. */
export function compareNumbers(a, b) {
  const left = BigInt(a);
  const right = BigInt(b);
  if (left === right) return 0;
  return left > right ? 1 : -1;
}

/** Compares two x.y.z versions exactly, whatever the size of their parts: -1, 0 or 1. Each must match ^\d+\.\d+\.\d+$. */
export function compareVersions(a, b) {
  const left = a.split('.');
  const right = b.split('.');
  for (let index = 0; index < 3; index += 1) {
    const order = compareNumbers(left[index], right[index]);
    if (order !== 0) return order;
  }
  return 0;
}

// A macOS version (14, 14.0, 14.2.1) as x.y.z, or undefined when it is not one.
function macosVersion(text) {
  if (typeof text !== 'string' || !/^\d+(?:\.\d+){0,2}$/.test(text)) return undefined;
  const parts = text.split('.');
  while (parts.length < 3) parts.push('0');
  return parts.join('.');
}

// The last line a tool wrote, for a refusal message.
const lastLine = (text) => text.trim().split('\n').at(-1)?.trim() || 'no output';

// Checks the signature of `bundle` with codesign and `flags` against the app's requirement. `subject` and `signature`
// name the bundle and its signature in the refusal.
async function verifyRequirement(bundle, bundleId, { flags, tools, signal, subject = 'it', signature = 'the code signature' }) {
  const { code, stderr } = await runTool(tools.codesign, ['--verify', ...flags, `-R=${appRequirement(bundleId)}`, bundle], { signal });
  if (code === 0) return;
  const reason = `codesign: ${lastLine(stderr)}`;
  if (code === REQUIREMENT_NOT_MET) throw new VerificationError('team', `${subject} is not signed as ${bundleId} with the Developer ID of the Subset team ${TEAM_ID} (${reason})`);
  throw new VerificationError('signature', `${signature} is not valid (${reason})`);
}

/**
 * Checks that the installed app at `bundle` is the Subset app `bundleId`, before it is quit or moved to the Trash: a
 * feed could name any app's bundle ID. Rejects with a VerificationError naming `bundle` when it is not, or when codesign
 * cannot tell. Not --strict, so an app is still ours after the Finder adds an attribute to it (a colour label).
 */
export async function verifyInstalled(bundle, bundleId, { tools = VERIFY_TOOLS, signal } = {}) {
  try {
    await verifyRequirement(bundle, bundleId, { flags: [], tools, signal, subject: bundle, signature: `the code signature of ${bundle}` });
  } catch (error) {
    if (signal?.aborted || error instanceof VerificationError) throw error;
    throw new VerificationError('signature', `codesign could not check ${bundle} (${error.code ?? error.message})`);
  }
}

/**
 * Checks the app bundle at `bundle` against what the feed says it is: { bundleId, version, build? } (build for a beta).
 * Resolves when every check passes; rejects with a VerificationError naming the first that does not.
 */
export async function verifyApp(bundle, expected, { tools = VERIFY_TOOLS, signal } = {}) {
  await verifyRequirement(bundle, expected.bundleId, { flags: ['--deep', '--strict'], tools, signal });

  const assessment = await runTool(tools.spctl, ['--assess', '--type', 'execute', '-vv', bundle], { signal });
  const source = /^source=(.*)$/m.exec(`${assessment.stderr}\n${assessment.stdout}`)?.[1].trim();
  if (assessment.code !== 0 || source !== 'Notarized Developer ID') {
    throw new VerificationError('notarization', `Gatekeeper does not accept it as a notarized Developer ID app (spctl: ${source ? `source=${source}` : lastLine(assessment.stderr)})`);
  }

  const info = await readInfoPlist(bundle, tools.plutil, { run: runTool, signal });
  if (info === undefined) throw new VerificationError('bundle ID', 'its Contents/Info.plist cannot be read');
  if (info.CFBundleIdentifier !== expected.bundleId) {
    throw new VerificationError('bundle ID', `its bundle ID is ${JSON.stringify(info.CFBundleIdentifier ?? null)}, not ${expected.bundleId}`);
  }
  if (info.CFBundleShortVersionString !== expected.version) {
    throw new VerificationError('version', `its version is ${JSON.stringify(info.CFBundleShortVersionString ?? null)}, not ${expected.version}`);
  }
  if (expected.build !== undefined && info.CFBundleVersion !== String(expected.build)) {
    throw new VerificationError('version', `its build is ${JSON.stringify(info.CFBundleVersion ?? null)}, not ${expected.build}`);
  }

  if (info.LSMinimumSystemVersion !== undefined) {
    const minimum = macosVersion(info.LSMinimumSystemVersion);
    if (minimum === undefined) throw new VerificationError('macOS version', `its minimum macOS version ${JSON.stringify(info.LSMinimumSystemVersion)} is not a version`);
    const product = await runTool(tools.swVers, ['-productVersion'], { signal });
    const running = product.code === 0 ? macosVersion(product.stdout.trim()) : undefined;
    if (running === undefined) throw new VerificationError('macOS version', 'the running macOS version cannot be read (sw_vers)');
    if (compareVersions(minimum, running) > 0) {
      throw new VerificationError('macOS version', `it needs macOS ${info.LSMinimumSystemVersion} or later, and this Mac runs ${product.stdout.trim()}`);
    }
  }
}
