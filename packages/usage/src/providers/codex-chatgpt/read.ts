import { consumeCodexResetCredit, readCodexProfile } from '../../codex.js';
import type { UsageProfile } from '../../index.js';
import { absolute, baseProfile, classified, type Stored } from '../present.js';
import type { PresentAdapter } from '../types.js';
import { info } from './info.js';

export const adapter: PresentAdapter<UsageProfile> = {
  info, kind: 'present', setup: 'home', minIntervalMs: 30_000, reset: consumeCodexResetCredit,
  parseAccount(value) {
    const base = baseProfile(value, info);
    const codexHome = base && absolute((value as Stored).codexHome);
    return base && codexHome ? { ...base, provider: 'codex-chatgpt', codexHome } : null;
  },
  sourceKey: (p) => p.codexHome,
  cacheKey: (p) => p.codexHome,
  shortRefusal: () => true,
  async read(p) {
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
