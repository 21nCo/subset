import { readAntigravityEmail } from '../../local-auth.js';
import { readSnapshot, snapshotProfile } from '../present.js';
import type { ClaudeProfile, PresentAdapter } from '../types.js';
import { info } from './info.js';

export const adapter: PresentAdapter<ClaudeProfile> = {
  info, kind: 'present', setup: 'snapshot', collector: 'shared', minIntervalMs: 0,
  parseAccount: (value) => snapshotProfile(info, value, false),
  sourceKey: (p) => p.snapshotFile,
  cacheKey: () => null,
  async read(p, ctx) {
    const snapshot = await readSnapshot(p);
    const email = ctx.localCredentials ? await readAntigravityEmail() : null;
    return email ? { ...snapshot, email } : snapshot;
  },
};
