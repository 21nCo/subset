import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'openrouter', name: 'OpenRouter', mark: 'openrouter', category: 'ai', signIn: 'env-key',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'OPENROUTER_BILLING_KEY', envWords: 'OPENROUTER', required: true,
      alsoAllows: 'An ordinary key can spend your credit. Better: a management key with Billing: Read Only.' },
  ],
  scopeField: { label: 'Workspace ID or short name, for budgets', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$', required: false },
  offers: { quota: 'part', credit: 'yes', spend: 'part', budget: 'part', entitlement: 'no' },
};
