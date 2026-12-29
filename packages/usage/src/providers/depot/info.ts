import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'depot', name: 'Depot', mark: 'depot', category: 'sandbox', signIn: 'env-key',
  docs: 'https://depot.dev/changelog/2026-11-19-billing-spend-api',
  credentials: [
    { slot: 'org', label: 'Organization token', suggestedEnv: 'DEPOT_ORG_TOKEN', envWords: 'DEPOT', required: true,
      alsoAllows: 'This token shows credit, spend and contract. It can also create, change and delete projects. Depot has no read-only organization token.' },
  ],
  offers: { quota: 'no', credit: 'yes', spend: 'part', budget: 'no', entitlement: 'part' },
};
