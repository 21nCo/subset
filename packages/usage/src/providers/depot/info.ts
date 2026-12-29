import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'depot', name: 'Depot', mark: 'depot', category: 'sandbox', signIn: 'env-key',
  docs: 'https://depot.dev/changelog/2026-11-19-billing-spend-api',
  credentials: [
    { slot: 'org', label: 'Organization token', suggestedEnv: 'DEPOT_ORG_TOKEN', envWords: 'DEPOT', required: true,
      alsoAllows: 'A read-only organization token is enough for the credit. The full organization token also shows the spend, but it can create, change and delete projects.' },
  ],
  offers: { quota: 'no', credit: 'yes', spend: 'part', budget: 'no', entitlement: 'part' },
};
