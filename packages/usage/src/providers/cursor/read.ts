import { readCursorProfile } from '../../cursor.js';
import type { CursorProfile } from '../../index.js';
import { baseProfile, validEnv, withHints, type Stored } from '../present.js';
import { validScope } from '../request.js';
import type { PresentAdapter } from '../types.js';
import { info } from './info.js';

export const adapter: PresentAdapter<CursorProfile> = {
  info, kind: 'present', setup: 'member', minIntervalMs: 60_000,
  parseAccount(value) {
    const base = baseProfile(value, info);
    if (!base) return null;
    const { credentialEnv, cursorUserId } = value as Stored;
    return validEnv(credentialEnv) && validScope(info, cursorUserId)
      ? { ...base, provider: 'cursor', managed: false, credentialEnv, cursorUserId } : null;
  },
  sourceKey: (p) => JSON.stringify([p.provider, p.credentialEnv, p.cursorUserId]),
  cacheKey: (p) => JSON.stringify([p.credentialEnv, p.cursorUserId]),
  read: (p, ctx) => withHints((fetch) => readCursorProfile(p, { fetch, env: ctx.env }), {
    missing_credentials: 'missing_key', refused_variable: 'missing_key', invalid_credentials: 'key_rejected',
    unauthorized: 'key_rejected', forbidden: 'no_permission', rate_limited: 'rate_limited', timeout: 'timeout',
    request_failed: 'provider_down', redirect_rejected: 'bad_answer', response_too_large: 'bad_answer',
    malformed_response: 'bad_answer', malformed_spend: 'bad_answer', pagination_limit: 'bad_answer',
    missing_user: 'wrong_scope', ambiguous_user: 'wrong_scope', invalid_profile: 'wrong_scope',
  }),
};
