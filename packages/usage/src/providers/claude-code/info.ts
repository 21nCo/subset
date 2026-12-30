import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'claude-code', name: 'Claude', mark: 'Cl', category: 'coding', signIn: 'snapshot',
  credentials: [],
  offers: { quota: 'yes', credit: 'no', spend: 'part', budget: 'part', entitlement: 'no' },
};
