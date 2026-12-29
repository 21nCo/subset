import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'xai', name: 'xAI', mark: 'xai', category: 'ai', signIn: 'env-key',
  docs: 'https://docs.x.ai/developers/rest-api-reference/management/billing',
  scopeHelp: 'Enter the ID of the team that owns this management key.',
  credentials: [
    { slot: 'management', label: 'Management key', suggestedEnv: 'XAI_MANAGEMENT_KEY', envWords: 'XAI', required: true,
      alsoAllows: 'This key can buy credit, change the spending limit and the payment method, and manage API keys.' },
  ],
  scopeField: { label: 'Team ID', pattern: '^[A-Za-z0-9-]{1,64}$', required: true },
  offers: { quota: 'no', credit: 'yes', spend: 'yes', budget: 'yes', entitlement: 'no' },
};
