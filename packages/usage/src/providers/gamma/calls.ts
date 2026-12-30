import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'me', method: 'GET', url: 'https://public-api.gamma.app/v1.0/me',
    keySlot: 'key', auth: { header: 'X-API-KEY', scheme: null } },
];
