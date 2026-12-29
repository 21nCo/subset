import { createHmac, randomBytes } from 'node:crypto';
import { credentialEnvAllowed } from '../index.js';
import { retryAfterOf } from '../local-auth.js';
import { cleanLabel } from '../measures.js';
import type { Answer, DeclaredCall, ErrorKind, KeyAccount, KeyAdapter, ProviderInfo, ReadContext } from './types.js';

const salt = randomBytes(32);
const day = 86_400_000;
type Options = { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; now?: () => number; paused?: ReadonlySet<string> };
type ParametersOfCall = NonNullable<Parameters<ReadContext['request']>[1]>;
const failure = (kind: ErrorKind, status: number | null = null, retryAfterMs: number | null = null, code: string | null = null): Answer =>
  ({ ok: false, kind, status, retryAfterMs, code });

export function validScope(info: ProviderInfo, scope: unknown): scope is string {
  return typeof scope === 'string' && !!scope && scope !== '.' && scope !== '..' && !/[/\\?#\p{Cc}]/u.test(scope)
    && !!info.scopeField && new RegExp(info.scopeField.pattern).test(scope);
}

export function errorKind(status: number, scoped = false): ErrorKind {
  if (status === 401) return 'key_rejected';
  if (status === 403) return 'no_permission';
  if (status === 429) return 'rate_limited';
  if (status >= 500 && status < 600) return 'provider_down';
  if (scoped && (status === 400 || status === 404)) return 'wrong_scope';
  return 'bad_answer';
}

function delay(response: Response, call: DeclaredCall, now: number) {
  const retry = retryAfterOf(response.headers.get('Retry-After'), now);
  if (retry !== null || !call.waitHeader || response.status !== 429) return retry;
  const { name, unit } = call.waitHeader;
  const reset = response.headers.get(name)?.trim();
  if (!reset || !/^\d+$/.test(reset)) return null;
  return Math.min(day, Math.max(0, Number(reset) * (unit === 'seconds' ? 1000 : 1) - now));
}

function errorCode(text: string, path?: string[]): string | null {
  if (!path?.length) return null;
  try {
    let value = JSON.parse(text);
    for (const field of path) value = value && Object.hasOwn(value, field) ? value[field] : null;
    return typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value) ? value : null;
  } catch { return null; }
}

/** Hands rows on while the answer is still arriving, so they count only once the request ends well. */
async function receiveLines(response: Response, limit: number, signal: AbortSignal, parse: (line: string) => unknown,
  onLine: NonNullable<ParametersOfCall['onLine']>, bad: (code?: string) => Answer): Promise<Answer> {
  const length = response.headers.get('content-length');
  if (response.redirected || response.status === 206 || Number(length) > limit) {
    void response.body?.cancel().catch(() => {});
    return bad(Number(length) > limit ? 'too_large' : undefined);
  }
  const reader = response.body?.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let tail = '';
  let previous: unknown;
  // One row is held back, so a broken line also withholds the row before it.
  const accept = (line: string) => {
    const row = parse(line);
    if (previous !== undefined) onLine(previous);
    previous = row;
  };
  try {
    while (reader) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) return bad('too_large');
      try {
        const lines = (tail + decoder.decode(chunk.value, { stream: true })).split('\n');
        tail = lines.pop()!;
        for (const line of lines) accept(line.replace(/\r$/, ''));
      } catch { return bad(); }
    }
    if (length !== null && !response.headers.has('content-encoding') && Number(length) !== size) return bad();
    try {
      tail += decoder.decode();
      if (tail) accept(tail);
      if (previous !== undefined) onLine(previous);
      return { ok: true, json: null };
    } catch { return bad(); }
  } finally {
    void reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

async function receive(response: Response, call: DeclaredCall, now: number, signal: AbortSignal,
  secrets: string[], onLine?: ParametersOfCall['onLine']): Promise<Answer> {
  const { status } = response;
  const retry = delay(response, call, now);
  const bad = () => failure('bad_answer', status, retry);
  const limit = call.maxBytes ?? 512 * 1024;
  // A provider might echo the Authorization header, even in a successful response.
  const echoesKey = (value: string) => secrets.some((key) => value.includes(key) || cleanLabel(value).includes(key));
  const parse = (raw: string) => {
    return JSON.parse(raw, (name, value) => {
      if (echoesKey(name) || (typeof value === 'string' && echoesKey(value))) throw new Error();
      return value;
    });
  };
  if (call.format === 'lines' && response.ok) return receiveLines(response, limit, signal, (line) => {
    if (echoesKey(line)) throw new Error();
    const row = parse(line);
    if (!record(row)) throw new Error();
    return row;
  }, onLine!, (code) => failure('bad_answer', status, retry, code));
  if (response.redirected || status === 206 || Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {});
    return bad();
  }
  const reader = response.body?.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  if (reader) {
    try {
      while (true) {
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > limit) return bad();
        chunks.push(chunk.value);
      }
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    if (!response.ok) {
      const code = errorCode(text, call.errorCodeAt);
      return failure(errorKind(status, usesScope(call)), status, retry, code && !echoesKey(code) ? code : null);
    }
    if (echoesKey(text)) return bad();
    return { ok: true, json: parse(text) };
  } catch { return bad(); }
}

export const usesScope = (call: DeclaredCall) => call.url.includes('{scope}') || !!call.body?.includes('{scope}')
  || Object.values(call.query ?? {}).includes('{scope}');
const record = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function trimKey(value: string) {
  let start = 0;
  let end = value.length;
  while (start < end && ' \r\n'.includes(value[start])) start++;
  while (end > start && ' \r\n'.includes(value[end - 1])) end--;
  return value.slice(start, end);
}

/** The host keeps the opaque cache key. Only context is passed to the reader. */
export function prepareRequests(adapter: KeyAdapter, account: KeyAccount, options: Options = {}) {
  const { env = process.env, fetch: send = globalThis.fetch, now = Date.now } = options;
  const { info } = adapter;
  const scope = account.scope === undefined ? info.scopeField?.whenEmpty : account.scope;
  const keys = new Map<string, string>();
  const fingerprint = createHmac('sha256', salt).update(JSON.stringify([info.id, account.id, scope]));
  for (const { slot } of info.credentials) {
    const name = account.credentials && Object.hasOwn(account.credentials, slot) ? account.credentials[slot] : undefined;
    const key = typeof name === 'string' && account.provider === info.id && credentialEnvAllowed(info.id, name, slot) && Object.hasOwn(env, name)
      ? trimKey(env[name] ?? '') : undefined;
    fingerprint.update(JSON.stringify([slot, name, key]));
    if (key) keys.set(slot, key);
  }
  // Copy declarations before handing control to the reader. No option can override a fixed field.
  const calls = structuredClone(adapter.calls);
  const needsScope = (call?: DeclaredCall) => scope === undefined ? info.scopeField?.required || (call && usesScope(call)) : !validScope(info, scope);
  const required = info.credentials.filter((field) => field.required);
  const invalid = new Set(keys.values()).size !== keys.size ? 'key_rejected'
    : needsScope() ? 'wrong_scope'
    : required.some(({ slot }) => !keys.has(slot)) ? 'missing_key'
    : required.some(({ slot }) => !/^[\x21-\x7e]+$/.test(keys.get(slot)!)) ? 'key_rejected' : null;

  async function request(id: string, args: ParametersOfCall = {}): Promise<Answer> {
    const call = calls.find((item) => item.id === id);
    if (!call || !record(args) || Reflect.ownKeys(args).some((name) => name !== 'query' && name !== 'onLine')) return failure('bad_answer');
    const { query = {}, onLine } = args;
    if (!record(query) || (call.format === 'lines' ? typeof onLine !== 'function' : onLine !== undefined)) return failure('bad_answer');
    if (invalid) return failure(invalid);
    const key = keys.get(call.keySlot);
    if (!key) return failure('missing_key');
    if (needsScope(call)) return failure('wrong_scope');
    if (options.paused?.has(call.keySlot) || !/^[\x21-\x7e]+$/.test(key)) return failure('key_rejected');
    if (!/^https:\/\/[^/?#{}]+\//.test(call.url) || /[?#]/.test(call.url)) return failure('bad_answer');
    const url = new URL(call.url.replaceAll('{scope}', encodeURIComponent(scope ?? '')));
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || !['GET', 'POST'].includes(call.method) || (call.method === 'POST') !== (typeof call.body === 'string')) return failure('bad_answer');
    for (const [name, value] of Object.entries(call.query ?? {})) url.searchParams.set(name, value === '{scope}' ? scope! : value);
    for (const name of Reflect.ownKeys(query)) {
      if (typeof name !== 'string' || !call.openQuery?.includes(name) || url.searchParams.has(name)) return failure('bad_answer');
      const value = query[name];
      if (typeof value !== 'string') return failure('bad_answer');
      url.searchParams.set(name, value);
    }
    const body = call.body?.replaceAll('{scope}', () => JSON.stringify(scope ?? '').slice(1, -1));
    const headers = { ...call.headers, [call.auth.header]: call.auth.scheme ? 'Bearer ' + key : key };
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<Answer>((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve(failure('timeout')); }, 15_000);
    });
    try {
      const answer = send(url.href, { method: call.method, headers, body, redirect: 'error', credentials: 'omit', signal })
        .then((response) => {
          signal.throwIfAborted();
          return receive(response, call, now(), signal, [...keys.values()], onLine);
        });
      return await Promise.race([answer, timeout]);
    } catch { return failure(signal.aborted ? 'timeout' : 'provider_down'); }
    finally { clearTimeout(timer!); }
  }

  // One account occupies one host read slot, even when a reader uses Promise.all.
  let tail: Promise<unknown> = Promise.resolve();
  const context: ReadContext = {
    hasKey: (slot) => keys.has(slot), now,
    request(id, args) {
      if (arguments.length > 2) return Promise.resolve(failure('bad_answer'));
      const next = tail.then(() => request(id, args)).catch(() => failure('bad_answer'));
      tail = next;
      return next;
    },
  };
  return { fingerprint: fingerprint.digest('hex'), invalid, context };
}
