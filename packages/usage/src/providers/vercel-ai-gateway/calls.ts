import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'credits', method: 'GET', url: 'https://ai-gateway.vercel.sh/v1/credits',
    keySlot: 'gateway', auth: { header: 'Authorization', scheme: 'Bearer' } },
  { id: 'budgets', method: 'GET', url: 'https://api.vercel.com/ai-gateway/budgets/list',
    keySlot: 'team', auth: { header: 'Authorization', scheme: 'Bearer' },
    query: { teamId: '{scope}', includeDefaultCovered: 'false' }, waitHeader: { name: 'X-RateLimit-Reset', unit: 'seconds' } },
];
