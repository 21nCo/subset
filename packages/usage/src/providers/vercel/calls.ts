import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'charges', method: 'GET', url: 'https://api.vercel.com/v1/billing/charges',
    keySlot: 'team', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'X-RateLimit-Reset', unit: 'seconds' },
    query: { teamId: '{scope}' }, openQuery: ['from', 'to'], format: 'lines', maxBytes: 16 * 1024 * 1024 },
];
