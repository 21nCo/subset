import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'instabox', name: 'Instabox', mark: 'instabox', category: 'sandbox', signIn: 'env-key',
  docs: 'https://instabox.sh/docs/account/billing.md',
  getKey: { url: 'https://dashboard.instabox.sh/api-keys', steps: [
    'In the dashboard sidebar select the workspace to read, then API keys, then Create Key.',
    'Choose Restricted and select only the scope images:read.',
    'Create the key and copy it right away. It is shown only once.',
  ] },
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'INSTABOX_USAGE_KEY', envWords: 'INSTABOX', required: true,
      alsoAllows: 'Give the key only images:read. It can then change nothing.' },
  ],
  offers: { quota: 'no', credit: 'yes', spend: 'yes', budget: 'part', entitlement: 'yes' },
};
