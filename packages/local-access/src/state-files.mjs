// Reading and replacing the JSON files Subset keeps, without losing one that cannot be read.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
// Errors that stay until somebody changes the file; any other read error may pass.
const LASTING = new Set(['EACCES', 'EPERM', 'EISDIR']);

/**
 * `ok` with the value; `missing`; `unreadable` when the content is not valid or the file cannot be
 * opened; or `failed` for a read error that may pass, when nothing is known about the file.
 * @returns {Promise<{ state: 'ok', value: any } | { state: 'missing' | 'unreadable' | 'failed', error: Error }>}
 */
export async function readStateFile(file, isValid = isRecord) {
  let text;
  try { text = await readFile(file, 'utf8'); }
  catch (error) { return { state: error?.code === 'ENOENT' ? 'missing' : LASTING.has(error?.code) ? 'unreadable' : 'failed', error }; }
  let value;
  try { value = JSON.parse(text); }
  catch (error) { return { state: 'unreadable', error }; }
  return isValid(value) ? { state: 'ok', value } : { state: 'unreadable', error: new Error('The file is not valid.') };
}

/** Where `setAside` puts unreadable copies of a file. */
export const setAsidePrefix = (file) => `${file}.unreadable-`;

/** Whether a name is a copy made here: one that was set aside, or one a stopped program did not finish. */
export const isStateCopy = (name) => /\.unreadable-\d{4}-\d\d-\d\dT[\d.-]+Z-[\da-f]{8}$|\.[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.tmp$/.test(name);

/** The file's value to change and write back, or undefined when there is none. An unreadable file is renamed aside first. */
export async function valueToReplace(file, isValid, still) {
  const read = await readStateFile(file, isValid);
  if (read.state === 'ok') return read.value;
  if (read.state === 'failed') throw read.error;
  if (read.state === 'unreadable') {
    const aside = `${setAsidePrefix(file)}${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
    still?.();
    await rename(file, aside);
    process.stderr.write(`${file} could not be read and was kept as ${aside}\n`);
  }
  return undefined;
}

/** Replaces the file in one step, readable only by its owner. */
export async function writeStateFile(file, text) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}
