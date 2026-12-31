import { readDevinProfile, type DevinProfile } from '../../devin.js';
import { withHints, toolProfile, toolSource } from '../present.js';
import type { PresentAdapter } from '../types.js';
import { info } from './info.js';

export const adapter: PresentAdapter<DevinProfile> = {
  info, kind: 'present', setup: 'tool', minIntervalMs: 60_000,
  parseAccount: (value) => toolProfile(info, 'devin', value),
  sourceKey: toolSource,
  cacheKey: (p, ctx) => String(ctx.localCredentials),
  read: (p, ctx) => withHints((fetch) => readDevinProfile(p, { localCredentials: ctx.localCredentials, fetch, env: ctx.env }), {
    devin_signed_out: 'missing_key', devin_refused_variable: 'missing_key', devin_missing_key: 'missing_key',
    devin_unauthorized: 'key_rejected', devin_rate_limited: 'rate_limited', devin_request_failed: 'provider_down',
    devin_server_rejected: 'wrong_scope', devin_no_quota: 'bad_answer',
  }),
};
