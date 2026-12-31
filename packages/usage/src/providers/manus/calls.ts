import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'credits', method: 'GET', url: 'https://api.manus.ai/v2/usage.availableCredits',
    keySlot: 'key', auth: { header: 'x-manus-api-key', scheme: null } },
];
