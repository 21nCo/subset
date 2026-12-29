import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'usage', method: 'GET', url: 'https://api.instabox.sh/v1/usage',
    keySlot: 'key', auth: { header: 'X-API-Key', scheme: null } },
];
