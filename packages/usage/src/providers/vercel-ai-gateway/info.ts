import type { ProviderInfo } from '../types.js';

export const info: ProviderInfo = {
  id: 'vercel-ai-gateway', name: 'Vercel AI Gateway', mark: 'vercel-ai-gateway', category: 'ai', signIn: 'env-key',
  docs: 'https://vercel.com/docs/ai-gateway/observability-and-spend/budgets',
  getKey: { url: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys', steps: [
    'Open AI Gateway API Keys for your team, click Create key, name it and copy it. It is shown only once.',
    'Optional, for budgets: at vercel.com/account/tokens name a token. Under Scope pick your team, then All Projects.',
    'Choose an expiration for that token, select Create and copy it.',
    'For budgets, also copy the Team ID, which starts with team_, from the team’s Settings under General.',
  ] },
  scopeHelp: 'For budgets, enter the team ID starting with team_ and name the team token variable.',
  credentials: [
    { slot: 'gateway', label: 'AI Gateway key', suggestedEnv: 'AI_GATEWAY_API_KEY', envWords: 'AI_GATEWAY', required: true,
      alsoAllows: 'This key can also spend your gateway credit.' },
    { slot: 'team', label: 'Vercel team token', suggestedEnv: 'VERCEL_TOKEN', envWords: 'VERCEL', required: false,
      alsoAllows: 'This token can also change things in the whole team. Vercel has no read-only token.' },
  ],
  scopeField: { label: 'Team ID, for budgets', pattern: '^team_[A-Za-z0-9]{1,64}$', required: false },
  offers: { quota: 'part', credit: 'yes', spend: 'no', budget: 'part', entitlement: 'part' },
};
