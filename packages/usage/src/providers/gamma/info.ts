import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'gamma', name: 'Gamma', mark: 'gamma', category: 'saas', signIn: 'env-key',
  docs: 'https://developers.gamma.app/workspace/get-me',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'GAMMA_API_KEY', envWords: 'GAMMA', required: true,
      alsoAllows: 'This key can also make documents and use credits.' },
  ],
  offers: { quota: 'no', credit: 'yes', spend: 'no', budget: 'no', entitlement: 'yes' },
};
