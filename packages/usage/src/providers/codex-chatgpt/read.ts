import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { consumeCodexResetCredit, readCodexProfile } from '../../codex.js';
import type { UsageProfile } from '../../index.js';
import { absolute, baseProfile, classified, needsLocal, type Stored } from '../present.js';
import type { PresentAdapter, PresentContext } from '../types.js';
import { info } from './info.js';

/** Changes with every sign-in, sign-out and change of the settings in this folder. */
const identity = (codexHome: string, file: string) => stat(join(codexHome, file)).then((info) => `${info.ino}.${info.size}.${info.ctimeMs}`, () => null);
/** Whether Codex keeps the sign-in in auth.json. In the keychain a new sign-in leaves no trace here. */
async function inFile(codexHome: string) {
  if (!await identity(codexHome, 'auth.json')) return false;
  const config = await readFile(join(codexHome, 'config.toml'), 'utf8').catch((error) => error?.code === 'ENOENT' ? '' : null);
  return config !== null && (/^\s*cli_auth_credentials_store\s*=\s*["']([^"']*)["']/m.exec(config)?.[1] ?? 'file') === 'file';
}

const allowed = (p: UsageProfile, ctx: PresentContext) => p.managed === true || ctx.localCredentials === true;

export const adapter: PresentAdapter<UsageProfile & { provider: 'codex-chatgpt' }> = {
  info, kind: 'present', setup: 'home', minIntervalMs: 30_000, reset: consumeCodexResetCredit,
  parseAccount(value) {
    const base = baseProfile(value, info);
    const codexHome = base && absolute((value as Stored).codexHome);
    return base && codexHome ? { ...base, provider: 'codex-chatgpt', codexHome } : null;
  },
  sourceKey: (p) => p.codexHome,
  // Without the permission not even the state of the files is looked at.
  cacheKey: async (p, ctx) => JSON.stringify([p.codexHome, allowed(p, ctx),
    ...(allowed(p, ctx) ? await Promise.all(['auth.json', 'config.toml'].map((file) => identity(p.codexHome, file))) : [])]),
  reusable: async (p, ctx) => !allowed(p, ctx) || await inFile(p.codexHome),
  shortRefusal: () => true,
  async read(p, ctx) {
    if (!allowed(p, ctx)) return needsLocal(p, 'Codex');
    const account = await readCodexProfile(p);
    const message = account.errors[0]?.message;
    return classified(account, {
      unauthorized: 'key_rejected', codex_rate_limited: 'rate_limited', unsupported: 'plan_required',
      unavailable: message === 'Codex app-server timed out.' ? 'timeout'
        : message === 'Codex app-server response malformed.' ? 'bad_answer' : 'provider_down',
      missing_limits: 'bad_answer',
    });
  },
};
