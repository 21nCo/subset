import type { DeclaredCall } from '../types.js';

export const calls: readonly DeclaredCall[] = [
  { id: 'credit', method: 'POST', url: 'https://api.depot.dev/depot.core.v1.CreditService/GetCreditBalance',
    keySlot: 'org', auth: { header: 'Authorization', scheme: 'Bearer' }, body: '{}',
    headers: { 'Connect-Protocol-Version': '1', 'Content-Type': 'application/json' }, errorCodeAt: ['code'] },
  { id: 'spend', method: 'POST', url: 'https://api.depot.dev/depot.core.v1.BillingService/GetSpendHistory',
    keySlot: 'org', auth: { header: 'Authorization', scheme: 'Bearer' }, body: '{}',
    headers: { 'Connect-Protocol-Version': '1', 'Content-Type': 'application/json' }, errorCodeAt: ['code'] },
  { id: 'contract', method: 'POST', url: 'https://api.depot.dev/depot.core.v1.BillingService/GetContractUsage',
    keySlot: 'org', auth: { header: 'Authorization', scheme: 'Bearer' }, body: '{}',
    headers: { 'Connect-Protocol-Version': '1', 'Content-Type': 'application/json' }, errorCodeAt: ['code'] },
];
