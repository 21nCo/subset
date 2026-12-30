import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'credits', method: 'GET', url: 'https://openrouter.ai/api/v1/credits',
    keySlot: 'key', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'X-RateLimit-Reset', unit: 'milliseconds' } },
  { id: 'activity', method: 'GET', url: 'https://openrouter.ai/api/v1/activity',
    keySlot: 'key', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'X-RateLimit-Reset', unit: 'milliseconds' }, maxBytes: 4 * 1024 * 1024 },
  { id: 'budgets', method: 'GET', url: 'https://openrouter.ai/api/v1/workspaces/{scope}/budgets',
    keySlot: 'key', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'X-RateLimit-Reset', unit: 'milliseconds' } },
  { id: 'key', method: 'GET', url: 'https://openrouter.ai/api/v1/key',
    keySlot: 'key', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'X-RateLimit-Reset', unit: 'milliseconds' } },
];
