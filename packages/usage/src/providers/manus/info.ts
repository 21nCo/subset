import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'manus', name: 'Manus', mark: 'manus', category: 'saas', signIn: 'env-key',
  docs: 'https://open.manus.ai/docs/v2/usage.availableCredits',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'MANUS_API_KEY', envWords: 'MANUS', required: true,
      alsoAllows: 'This key has full access to the account.' },
  ],
  offers: { quota: 'no', credit: 'yes', spend: 'no', budget: 'no', entitlement: 'yes' },
};
