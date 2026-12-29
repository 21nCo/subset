import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'balance', method: 'GET', url: 'https://management-api.x.ai/v1/billing/teams/{scope}/prepaid/balance',
    keySlot: 'management', auth: { header: 'Authorization', scheme: 'Bearer' } },
  { id: 'invoice', method: 'GET', url: 'https://management-api.x.ai/v1/billing/teams/{scope}/postpaid/invoice/preview',
    keySlot: 'management', auth: { header: 'Authorization', scheme: 'Bearer' } },
  { id: 'limits', method: 'GET', url: 'https://management-api.x.ai/v1/billing/teams/{scope}/postpaid/spending-limits',
    keySlot: 'management', auth: { header: 'Authorization', scheme: 'Bearer' } },
];
