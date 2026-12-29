import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'railway', name: 'Railway', mark: 'railway', category: 'hosting', signIn: 'env-key',
  docs: 'https://docs.railway.com/integrations/api',
  scopeHelp: 'Enter the workspace ID for this token. Railway’s money amounts have no confirmed unit yet.',
  credentials: [
    { slot: 'workspace', label: 'Workspace token', suggestedEnv: 'RAILWAY_WORKSPACE_TOKEN', envWords: 'RAILWAY', required: true,
      alsoAllows: 'This token can also change everything in the workspace. Railway has no read-only token.' },
  ],
  scopeField: { label: 'Workspace ID', pattern: '^[A-Za-z0-9-]{1,64}$', required: true },
  offers: { quota: 'no', credit: 'yes', spend: 'yes', budget: 'yes', entitlement: 'yes' },
};
