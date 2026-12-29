import { readAmpProfile, type AmpProfile } from '../../amp.js';
import { classified, toolProfile, toolSource } from '../present.js';
import type { PresentAdapter } from '../types.js';
import { info } from './info.js';

export const adapter: PresentAdapter<AmpProfile> = {
  info, kind: 'present', setup: 'tool', minIntervalMs: 60_000,
  parseAccount: (value) => toolProfile(info, 'amp', value),
  sourceKey: toolSource,
  cacheKey: () => '',
  shortRefusal: (p) => !p.credentialEnv,
  read: async (p) => classified(await readAmpProfile(p), {
    amp_signed_out: 'key_rejected', amp_refused_variable: 'missing_key', amp_missing_key: 'missing_key',
    amp_unreadable: 'bad_answer', amp_failed: 'provider_down', amp_missing_cli: 'provider_down',
  }),
};
