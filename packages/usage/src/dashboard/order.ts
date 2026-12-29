import { clock, type Account } from './model.js';
/** The three orders today's dashboard has. */
export const ORDERS = [{ id: 'default', name: 'Default order' }, { id: 'recent', name: 'Recently used first' }, { id: 'expiring', name: 'Expiring first' }] as const;
export type Order = (typeof ORDERS)[number]['id'];
/** When a quota last went up. */
const usedAt = (account: Account) => Math.max(0, ...(account.quota ?? []).map((window) => { const past = window.past ?? []; for (let index = past.length - 1; index > 0; index--) if (past[index][1] > past[index - 1][1]) return past[index][0]; return 0; }));
const soonest = (account: Account) => Math.min(Infinity, ...(account.quota ?? []).flatMap((window) => window.resetsInH === null ? [] : [window.resetsInH]));
const key = (account: Account, order: Order) => order === 'recent' ? -usedAt(account) : order === 'expiring' ? soonest(account) : 0;
export const sorted = (accounts: Account[], order: Order) => order === 'default' ? accounts : [...accounts].sort((a, b) => { const [x, y] = [key(a, order), key(b, order)]; return x === y ? 0 : x < y ? -1 : 1; });
