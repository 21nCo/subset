import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'factory-droid', name: 'Factory Droid', mark: 'Fd', category: 'coding', signIn: 'local-login',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'FACTORY_API_KEY', envWords: 'FACTORY|DROID', required: false },
  ],
  offers: { quota: 'yes', credit: 'part', spend: 'no', budget: 'no', entitlement: 'no' },
};
