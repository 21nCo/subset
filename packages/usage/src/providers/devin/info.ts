import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'devin', name: 'Devin', mark: 'Dv', category: 'coding', signIn: 'local-login',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'DEVIN_API_KEY', envWords: 'DEVIN|WINDSURF', required: false },
  ],
  offers: { quota: 'yes', credit: 'no', spend: 'no', budget: 'no', entitlement: 'no' },
};
