import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { cleanLabel } from '@subset.dev/usage-core/measures';
import { adapterFor } from '@subset.dev/usage-core/providers/registry';
import { isRecord, readStateFile, valueToReplace, writeStateFile } from '@subset.dev/local-access/state-files';
import { copiedOf, storedNamesIn } from './stored-keys.mjs';

export const maxAccounts = 50;
export const full = 'The dashboard already has 50 accounts.';
export const busy = 'Another process is updating usage accounts. Try again.';
export const marksOf = (item) => ({
  ...(item?.hidden === true ? { hidden: true } : {}),
  ...(item?.pinned === true ? { pinned: true } : {}),
});

export function edited(item, changes) {
  const updated = { ...item, ...changes };
  for (const mark of ['hidden', 'pinned']) if (!updated[mark]) delete updated[mark];
  return updated;
}

export const accountsFile = (directory) => join(directory, 'usage-accounts.json');
export const validAccounts = (value) => isRecord(value) && value.schemaVersion === 1 && Array.isArray(value.accounts);
const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

// Keep the original rows for writes. Only the adapter's projection may reach a reader.
// Even an entry without a usable ID needs a stable address for hiding and removal.
function project(rows, present) {
  const ids = new Set(present.map(({ id }) => id));
  const reserved = new Set(rows.map((item) => item?.id).filter(validId));
  const sources = new Set();
  return rows.map((item) => {
    let id = item?.id;
    const usable = validId(id) && !ids.has(id);
    if (!usable) {
      const digest = createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0, 24);
      let index = 0;
      do { id = `unknown_${digest}_${index++}`; } while (ids.has(id) || reserved.has(id));
    }
    ids.add(id);
    const adapter = adapterFor(item?.provider);
    const value = usable && adapter?.kind === 'key' && adapter.parseAccount({ label: '', ...item });
    if (value) {
      const source = adapter.sourceKey(value);
      if (!sources.has(source)) {
        sources.add(source);
        return { ...value, ...marksOf(item), ...copiedOf(item) };
      }
    }
    const label = typeof item?.label === 'string' ? cleanLabel(item.label) : '';
    return { id, label, provider: 'unknown', ...marksOf(item) };
  });
}

async function release(lock, owner) {
  // A second cleaner can only unlink this exact owner's file. A new lock is
  // already non-empty when it appears, so rmdir can never remove it.
  await rm(join(lock, owner), { force: true });
  await rmdir(lock).catch((error) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  });
}

const run = promisify(execFile);
async function birthOf(pid) {
  try {
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      return /^\d+$/.test(ticks) ? `linux-${ticks}` : null;
    }
    const { stdout } = await run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      timeout: 2_000, env: { LC_ALL: 'C', TZ: 'UTC0' },
    });
    return stdout.trim() ? Buffer.from(stdout.trim()).toString('base64url') : null;
  } catch { return null; }
}

let ownBirth;
async function recover(lock) {
  let files;
  try { files = await readdir(lock); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (files.length !== 1) return;
  const [owner] = files;
  const match = /^([1-9]\d*)-[\da-f-]{36}(?:\.([A-Za-z0-9_-]+))?$/.exec(owner);
  if (!match) return;
  try { process.kill(Number(match[1]), 0); }
  catch (error) { if (error.code === 'ESRCH') { await release(lock, owner); return; } }
  const birth = match[2] && await birthOf(Number(match[1]));
  if (birth && birth.startsWith('linux-') === match[2].startsWith('linux-') && birth !== match[2]) await release(lock, owner);
}

// Publish an exclusive lock file and its PID together. Unlike the server's
// lifetime lock, this one is held only for a settings read/change/write.
export async function withAccountLock(directory, change, timeoutMs = 5000) {
  const lock = join(directory, 'usage-accounts.lock');
  ownBirth ??= birthOf(process.pid);
  const birth = await ownBirth;
  const owner = `${process.pid}-${randomUUID()}${birth ? '.' + birth : ''}`;
  const pending = `${lock}.${owner}`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await mkdir(pending, { mode: 0o700 });
  let held = false;
  try {
    await writeFile(join(pending, owner), '', { flag: 'wx', mode: 0o600 });
    const deadline = performance.now() + timeoutMs;
    while (!held) {
      try { await rename(pending, lock); held = true; }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
        if (performance.now() >= deadline) throw new Error(busy);
        await recover(lock);
        await wait(20);
      }
    }
    return await change();
  } finally {
    await release(held ? lock : pending, owner);
  }
}

export async function keyAccounts(directory, present, writing = false) {
  const file = accountsFile(directory);
  const read = await readStateFile(file, validAccounts);
  if (writing && read.state === 'failed') throw read.error;
  const data = read.state === 'ok' ? read.value : { schemaVersion: 1, accounts: [] };
  const rows = data.accounts;
  const profiles = project(rows, present);
  async function save() {
    // Merely reading, or editing the other file, must not move a damaged file.
    if (read.state === 'unreadable' && await valueToReplace(file, validAccounts)) throw new Error(busy);
    await writeStateFile(file, JSON.stringify(data, null, 2) + '\n');
  }
  return {
    profiles,
    /** The stored keys a row names, also a row that cannot be read. */
    storedNames: (id) => storedNamesIn(rows[profiles.findIndex((profile) => profile.id === id)] ?? null),
    async add(profile) {
      const adapter = adapterFor(profile.provider);
      const source = adapter.sourceKey(profile);
      if (profiles.some((item) => item.provider === profile.provider && adapter.sourceKey(item) === source)) {
        throw new Error('Duplicate usage profile configuration.');
      }
      rows.push(profile);
      await save();
    },
    async change(id, changes) {
      const index = profiles.findIndex((profile) => profile.id === id);
      if (index < 0) throw new Error('Account was not found.');
      if (changes) {
        const item = rows[index];
        // Giving a broken row an ID must never enable its reader. Retain the
        // unmodified value inside the placeholder when it needs its first edit.
        const base = item?.id === id ? item : { ...profiles[index], original: item };
        rows[index] = edited(base, changes);
      } else rows.splice(index, 1);
      await save();
      return changes ? edited(profiles[index], changes) : { id };
    },
  };
}
