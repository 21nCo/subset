import type { DeclaredCall } from '../types.js';

const query = (id: string, text: string): DeclaredCall => ({
  id, method: 'POST', url: 'https://backboard.railway.com/graphql/v2',
  keySlot: 'workspace', auth: { header: 'Authorization', scheme: 'Bearer' },
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: text, variables: { workspaceId: '{scope}' } }),
});

export const calls: readonly DeclaredCall[] = [
  query('plan', 'query Plan($workspaceId: String!) { workspace(workspaceId: $workspaceId) { plan } }'),
  query('customer', `query Customer($workspaceId: String!) {
    workspace(workspaceId: $workspaceId) {
      customer {
        creditBalance remainingUsageCreditBalance currentUsage billingPeriod { start end }
        isTrialing trialDaysRemaining usageLimit { softLimit hardLimit isOverLimit }
      }
    }
  }`),
  query('agent', 'query Agent($workspaceId: String!) { agentUsage(workspaceId: $workspaceId) { hardLimitCents totalUsedCents } }'),
];
