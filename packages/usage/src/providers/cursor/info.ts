import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'cursor', name: 'Cursor team', mark: 'Cu', category: 'coding', signIn: 'env-key',
  docs: 'https://cursor.com/docs/account/teams/admin-api',
  scopeHelp: 'Use the member ID starting with user_ from /teams/members.',
  credentials: [
    { slot: 'key', label: 'API key', suggestedEnv: 'CURSOR_TEAM_KEY', envWords: 'CURSOR', required: true },
  ],
  scopeField: { label: 'User ID', pattern: '^user_[a-zA-Z0-9_-]{1,251}$', required: true },
  offers: { quota: 'no', credit: 'no', spend: 'yes', budget: 'part', entitlement: 'no' },
};
