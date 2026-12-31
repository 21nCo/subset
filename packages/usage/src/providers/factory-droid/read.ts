import { readFactoryProfile, type FactoryProfile } from '../../factory.js';
import { absolute, baseProfile, validEnv, withHints, type Stored } from '../present.js';
import type { PresentAdapter } from '../types.js';
import { info } from './info.js';

export const adapter: PresentAdapter<FactoryProfile> = {
  info, kind: 'present', setup: 'optional-home', minIntervalMs: 60_000,
  parseAccount(value) {
    const base = baseProfile(value, info);
    if (!base) return null;
    const { credentialEnv, factoryHome } = value as Stored;
    const home = absolute(factoryHome);
    if (!home || (credentialEnv !== undefined && !validEnv(credentialEnv))) return null;
    return { ...base, provider: 'factory-droid', managed: false, factoryHome: home, ...(credentialEnv ? { credentialEnv } : {}) };
  },
  sourceKey: (p) => JSON.stringify([p.provider, p.factoryHome, p.credentialEnv]),
  cacheKey: (p, ctx) => String(ctx.localCredentials),
  read: (p, ctx) => withHints((fetch) => readFactoryProfile(p, { localCredentials: ctx.localCredentials, fetch, env: ctx.env, now: ctx.now }), {
    factory_signed_out: 'missing_key', factory_missing_key: 'missing_key', factory_refused_variable: 'missing_key',
    factory_token_expired: 'key_rejected', factory_unauthorized: 'key_rejected', factory_sign_in_unclear: 'key_rejected', factory_rate_limited: 'rate_limited',
    factory_request_failed: 'provider_down', factory_identity_failed: 'provider_down', factory_local_unreadable: 'bad_answer',
    factory_no_rate_limits: 'plan_required', missing_limits: 'bad_answer',
  }),
};
