import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'digitalocean', name: 'DigitalOcean', mark: 'digitalocean', category: 'hosting', signIn: 'env-key',
  docs: 'https://docs.digitalocean.com/reference/api/scopes/',
  credentials: [
    { slot: 'token', label: 'Billing token', suggestedEnv: 'DIGITALOCEAN_BILLING_TOKEN', envWords: 'DIGITALOCEAN', required: true,
      alsoAllows: 'Give the token only billing:read. It can then change nothing.' },
  ],
  offers: { quota: 'no', credit: 'yes', spend: 'yes', budget: 'part', entitlement: 'no' },
};
