import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'balance', method: 'GET', url: 'https://api.digitalocean.com/v2/customers/my/balance',
    keySlot: 'token', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'ratelimit-reset', unit: 'seconds' } },
  { id: 'wallets', method: 'GET', url: 'https://api.digitalocean.com/v2/billing/my/wallets',
    keySlot: 'token', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'ratelimit-reset', unit: 'seconds' } },
  { id: 'alerts', method: 'GET', url: 'https://api.digitalocean.com/v2/billing/my/spend_alerts',
    keySlot: 'token', auth: { header: 'Authorization', scheme: 'Bearer' }, waitHeader: { name: 'ratelimit-reset', unit: 'seconds' } },
];
