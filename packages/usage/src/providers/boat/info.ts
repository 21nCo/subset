import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'boat', name: 'boat.dev', mark: 'boat', category: 'sandbox', signIn: 'env-key',
  docs: 'https://docs.boat.dev/api-keys/scopes',
  getKey: { url: 'https://boat.dev/dashboard?tab=api-keys', steps: [
    'Open the API Keys tab in the dashboard with Personal selected.',
    'Create a key, set its expiry, and allow only the action account.read.',
    'Copy the key right away. It is shown only once.',
    'Optional, for an organization: run boat org list and copy the ID that starts with team_.',
  ] },
  scopeHelp: 'Enter an ID starting with team_ or leave empty for personal use.',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'BOAT_USAGE_KEY', envWords: 'BOAT', required: true,
      alsoAllows: 'Give the key only account.read. It can then change nothing.' },
  ],
  scopeField: { label: 'Organization ID', pattern: '^(personal|team_[A-Za-z0-9_-]{1,64})$', required: false, whenEmpty: 'personal' },
  offers: { quota: 'no', credit: 'yes', spend: 'yes', budget: 'no', entitlement: 'yes' },
};
