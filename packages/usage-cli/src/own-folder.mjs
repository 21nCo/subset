// Only the user may write to the folders that hold what `serve` opens and what the CLI tools run.
import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { type } from 'node:os';
import { dirname, join } from 'node:path';

const refuse = () => { throw Object.assign(new Error('The folder belongs to another user.'), { code: 'EACCES' }); };

/** Removes what a Mac's access list allows, as the mode does not show it. What it denies stays. */
function removeAllowed(folder) {
  const run = (command, ...args) => { const { status, stdout } = spawnSync(command, args, { cwd: folder, encoding: 'utf8' }); return status === 0 ? stdout : refuse(); };
  // The rights come last, without a space, so a name with " allow " in it is no match. A list holds 128 entries at most: one that is still there then does not go.
  for (let entry, left = 128; (entry = /^ (\d+): .* allow \S*$/m.exec(run('/bin/ls', '-lde', '.'))); left -= 1) run('/bin/chmod', '-a#', left ? entry[1] : refuse(), '.');
}

/** Makes the folder, or takes the write rights of others from it. One of another user is an error, and so is another user's link, which could lead elsewhere later; root's link is not. */
export async function ownFolder(folder) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (!process.getuid) return;
  const ownMode = async () => {
    const { uid, mode } = await stat(folder);
    return uid === process.getuid() && [0, uid].includes((await lstat(folder)).uid) ? mode : refuse();
  };
  let mode = await ownMode(); // First, as a link of another user may lead to a folder that is none of ours to change.
  if (type() === 'Darwin') { removeAllowed(folder); mode = await ownMode(); } // Again, as the list could let others take the folder.
  if (mode & 0o022) await chmod(folder, mode & 0o7755);
}

/** No entry when it is not there; every other reason is an error. */
const gone = (error) => { if (error.code !== 'ENOENT') throw error; };

/** An error when everybody can write to the folder that holds this path and it has no sticky bit: another user could put a folder of their own in its place. */
export async function safeAbove(folder) {
  const above = process.getuid && await stat(dirname(folder)).catch(gone);
  if (above && (above.mode & 0o1002) === 0o002) refuse();
}

/** What ownFolder does, for the folder of the sign-ins when it exists. An account folder of another user is an error too, and stays. */
export async function ownSignIns(folder) {
  if (!process.getuid || !(await lstat(folder).catch(gone))) return;
  await ownFolder(folder);
  for (const name of await readdir(folder)) {
    const entry = await lstat(join(folder, name)).catch(gone); // A running server may have just removed it.
    if (entry && entry.uid !== process.getuid()) refuse();
  }
}

/** Removes collectors another user put into the folder while they could write to it. */
export async function removeForeignCollectors(folder, user = process.getuid?.()) {
  for (const name of user === undefined ? [] : await readdir(folder)) {
    // A Mac's disk takes some other characters for these letters, and may not see invisible ones.
    if (/^subset-usage-collect(-[0-9a-f]{10})?$/i.test(name.normalize('NFKC').replace(/\p{Cf}/gu, '')) && (await lstat(join(folder, name))).uid !== user) await rm(join(folder, name));
  }
}
