import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'boat', name: 'boat.dev', mark: 'boat', category: 'sandbox', signIn: 'env-key',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'BOAT_USAGE_KEY', envWords: 'BOAT', required: true,
      alsoAllows: 'Give the key only account.read. It can then change nothing.' },
  ],
  scopeField: { label: 'Organization ID', pattern: '^(personal|team_[A-Za-z0-9_-]{1,64})$', required: false, whenEmpty: 'personal' },
  offers: { quota: 'no', credit: 'yes', spend: 'yes', budget: 'no', entitlement: 'yes' },
};
