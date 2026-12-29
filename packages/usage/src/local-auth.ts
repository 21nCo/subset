import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';

/**
 * Read-only access to sign-ins that another CLI stored on this computer. Used only when the
 * user turns on local credential reading. Nothing here refreshes, writes, or logs a credential,
 * and child-process errors are never surfaced because they can contain the secret.
 */
export type SecretReader = (service: string, account?: string) => Promise<string | null>;

/** The consent check for the account being read. A stored sign-in is read, and a request sent with it, only after asking. */
const consent = new AsyncLocalStorage<() => Promise<void>>();
export const withConsent = <T>(check: () => Promise<void>, use: () => Promise<T>): Promise<T> => consent.run(check, use);
/** Rejects once local sign-ins are off, which is never the same as a missing answer. */
export const askConsent = async (): Promise<void> => { await consent.getStore()?.(); };

/** macOS login keychain lookup through the system `security` tool. Other platforms return null. */
export const readKeychainSecret: SecretReader = async (service, account) => {
  await askConsent();
  if (process.platform !== 'darwin') return Promise.resolve(null);
  const args = ['find-generic-password', '-s', service, ...(account ? ['-a', account] : []), '-w'];
  return new Promise((resolve) => {
    // A first read can show a macOS access prompt, so allow time for the user to answer it.
    const child = execFile('/usr/bin/security', args, {
      env: { HOME: homedir(), PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    }, (error, stdout) => resolve(error ? null : stdout.trim() || null));
    child.stdin?.end();
  });
};

/** Reads a small regular file without following links or blocking on special files. */
export async function readSmallFile(path: string, maxBytes = 64 * 1024): Promise<string | null> {
  await askConsent();
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) return null;
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bytesRead > maxBytes ? null : buffer.subarray(0, bytesRead).toString('utf8');
  } catch { return null; }
  finally { await handle?.close().catch(() => {}); }
}

export async function fileExists(path: string): Promise<boolean> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK); return true; }
  catch (error) { return (error as NodeJS.ErrnoException)?.code !== 'ENOENT'; }
  finally { await handle?.close().catch(() => {}); }
}

/** Unverified JWT claims, used only to read expiry and the signed-in email for display. */
export function jwtClaims(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part || part.length > 16_384) return null;
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

/** Retry-After as delay-seconds or an HTTP date, capped at 24 hours. */
export function retryAfterOf(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, 86_400_000);
  // Date.parse also accepts fractional seconds as a month and year.
  if (!/^[A-Za-z]{3,9}[, ]/.test(trimmed)) return null;
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, Math.min(date - now, 86_400_000)) : null;
}

/** Fetches JSON from a fixed HTTPS origin with a timeout, no redirects, and a response size bound. */
export async function fetchJson(url: string, init: { headers: Record<string, string>; method?: string; body?: string },
  options: { fetch?: typeof globalThis.fetch; timeoutMs?: number; maxBytes?: number } = {}): Promise<{ status: number; json: unknown; retryAfterMs: number | null }> {
  await askConsent();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  try {
    const response = await (options.fetch ?? globalThis.fetch)(url, { ...init, redirect: 'error', credentials: 'omit', signal: controller.signal });
    const retryAfterMs = retryAfterOf(response.headers.get('retry-after'));
    // Stream the body and stop at the byte limit, so an oversized response is never fully buffered.
    const maxBytes = options.maxBytes ?? 512 * 1024;
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) { await reader.cancel().catch(() => {}); return { status: response.status, json: null, retryAfterMs }; }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
    }
    const text = Buffer.concat(chunks).toString('utf8');
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: response.status, json, retryAfterMs };
  } finally { clearTimeout(timer); }
}

/**
 * The email of the Antigravity CLI sign-in, from the `email` claim of the id_token it stores.
 * Only that claim is read; tokens are never used or returned. Opt-in local sign-ins only.
 */
export async function readAntigravityEmail(home = homedir()): Promise<string | null> {
  try {
    const store = JSON.parse((await readSmallFile(`${home}/.gemini/antigravity-cli/antigravity-oauth-token`)) ?? 'null');
    const email = typeof store?.id_token === 'string' ? jwtClaims(store.id_token)?.email : null;
    return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  } catch { return null; }
}
