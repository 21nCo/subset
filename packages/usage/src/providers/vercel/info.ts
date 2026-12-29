import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'vercel', name: 'Vercel', mark: 'vercel', category: 'hosting', signIn: 'env-key',
  docs: 'https://vercel.com/docs/rest-api/billing/list-focus-billing-charges',
  scopeHelp: 'Enter the team ID starting with team_. A project token cannot read billing.',
  credentials: [
    { slot: 'team', label: 'Vercel team token', suggestedEnv: 'VERCEL_TOKEN', envWords: 'VERCEL', required: true,
      alsoAllows: 'This token can also change things in the whole team. Vercel has no read-only token.' },
  ],
  scopeField: { label: 'Team ID', pattern: '^team_[A-Za-z0-9]{1,64}$', required: true },
  offers: { quota: 'no', credit: 'no', spend: 'yes', budget: 'no', entitlement: 'no' },
};
