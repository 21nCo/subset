import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'amp', name: 'Amp', mark: 'Am', category: 'coding', signIn: 'cli',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'AMP_API_KEY', envWords: 'AMP', required: false },
  ],
  offers: { quota: 'no', credit: 'yes', spend: 'no', budget: 'no', entitlement: 'no' },
};
