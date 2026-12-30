import { readCursorLocalProfile, type CursorLocalProfile } from '../../cursor-local.js';
import { withHints, needsLocal, toolProfile, toolSource } from '../present.js';
import type { PresentAdapter } from '../types.js';
import { info } from './info.js';

export const adapter: PresentAdapter<CursorLocalProfile> = {
  info, kind: 'present', setup: 'tool', minIntervalMs: 120_000,
  parseAccount: (value) => toolProfile(info, 'cursor-local', value),
  sourceKey: toolSource,
  cacheKey: (p, ctx) => String(ctx.localCredentials),
  read: (p, ctx) => !ctx.localCredentials ? Promise.resolve(needsLocal(p, info.name)) : withHints((fetch) => readCursorLocalProfile(p, { fetch }), {
    cursor_signed_out: 'missing_key', cursor_token_expired: 'key_rejected', cursor_unauthorized: 'key_rejected', cursor_sign_in_unclear: 'key_rejected',
    cursor_request_failed: 'provider_down', cursor_rate_limited: 'rate_limited', cursor_state_unreadable: 'bad_answer',
    cursor_unsupported_platform: 'plan_required', missing_limits: 'bad_answer',
  }),
};
