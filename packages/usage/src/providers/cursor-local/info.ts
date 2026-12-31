import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'cursor-local', name: 'Cursor', mark: 'Cu', category: 'coding', signIn: 'local-login',
  credentials: [],
  offers: { quota: 'yes', credit: 'part', spend: 'part', budget: 'part', entitlement: 'no' },
};
