import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'railway', name: 'Railway', mark: 'railway', category: 'hosting', signIn: 'env-key',
  docs: 'https://docs.railway.com/integrations/api',
  getKey: { url: 'https://railway.com/account/tokens', steps: [
    'On the Tokens page of your account settings, enter a name under New Token.',
    'Under Workspace select your workspace. Do not leave No workspace selected.',
    'Click Create and copy the token.',
    'Copy the workspace ID: press Cmd or Ctrl + K in Railway and choose Copy Active Workspace ID, or run railway whoami --json.',
  ] },
  scopeHelp: 'Enter the workspace ID for this token. Railway’s money amounts have no confirmed unit yet.',
  credentials: [
    { slot: 'workspace', label: 'Workspace token', suggestedEnv: 'RAILWAY_WORKSPACE_TOKEN', envWords: 'RAILWAY', required: true,
      alsoAllows: 'This token can also change everything in the workspace. Railway has no read-only token.' },
  ],
  scopeField: { label: 'Workspace ID', pattern: '^[A-Za-z0-9-]{1,64}$', required: true },
  offers: { quota: 'no', credit: 'yes', spend: 'yes', budget: 'yes', entitlement: 'yes' },
};
