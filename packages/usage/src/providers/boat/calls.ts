import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'limits', method: 'GET', url: 'https://boat.dev/api/v1/limits',
    keySlot: 'key', auth: { header: 'Authorization', scheme: 'Bearer' }, query: { org: '{scope}' }, errorCodeAt: ['code'] },
  { id: 'spend', method: 'GET', url: 'https://boat.dev/api/v1/spend',
    keySlot: 'key', auth: { header: 'Authorization', scheme: 'Bearer' }, query: { org: '{scope}' }, errorCodeAt: ['code'] },
];
