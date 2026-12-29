import type { UsageHistory } from '../history.js';
import { sortAccounts, type SortMode } from '../present.js';
import type { Account } from './model.js';
/** The three orders today's dashboard has. */
export const ORDERS = [{ id: 'default', name: 'Default order' }, { id: 'recent', name: 'Recently used first' }, { id: 'expiring', name: 'Expiring first' }] as const;
export type Order = SortMode;
export function sorted(accounts: Account[], order: Order, history: UsageHistory | undefined, now: number) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  return sortAccounts(accounts.map((account) => account.usage), order, history, now)
    .map((account) => byId.get(account.id)!);
}
