import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'openrouter', name: 'OpenRouter', mark: 'openrouter', category: 'ai', signIn: 'env-key',
  docs: 'https://openrouter.ai/docs/guides/overview/auth/fine-grained-management-keys',
  getKey: { url: 'https://openrouter.ai/settings/management-keys', steps: [
    'Open Management API Keys, click New key, and set a name and expiration.',
    'Under Access level choose Custom. Set Billing, Activity and Budgets to Read Only, and leave the rest at None.',
    'Create the key and copy it right away. It is shown only once.',
    'Optional, for budgets: open the workspace’s Settings. Its short name is in the address, after /workspaces/.',
  ] },
  scopeHelp: 'For budgets, enter the workspace ID or short name and allow Budgets: Read Only.',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'OPENROUTER_BILLING_KEY', envWords: 'OPENROUTER', required: true,
      alsoAllows: 'An ordinary key can spend your credit. Better: a management key with Billing: Read Only.' },
  ],
  scopeField: { label: 'Workspace ID or short name, for budgets', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$', required: false },
  offers: { quota: 'part', credit: 'yes', spend: 'part', budget: 'part', entitlement: 'no' },
};
