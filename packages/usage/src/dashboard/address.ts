import { CATEGORIES, PROVIDERS, type Category } from './model.js';
/** A page of the app, as the part of the address after `#`, so a reload stays on it and the browser's Back goes to the one before. */
export type Place = 'home' | 'runs-out' | 'spend' | 'accounts' | Category;
export interface Spot { place: Place; /** The provider whose page is open. */ open: string | null; add: boolean; addKind: Category | null; addProvider: string | null }
const PLACES: readonly string[] = ['home', 'runs-out', 'spend', 'accounts', ...CATEGORIES.map((item) => item.id)];
const kindOr = (id: string | undefined) => CATEGORIES.find((item) => item.id === id)?.id ?? null;
const providerOr = (id: string | undefined) => PROVIDERS.find((item) => item.id === id) ?? null;

export function addressOf({ place, open, add, addKind, addProvider }: Spot) {
  if (add) return `#/add/${[addKind ?? 'any', ...(addProvider ? [addProvider] : [])].join('/')}`;
  return open ? `#/${place}/${open}` : place === 'home' ? '' : `#/${place}`;
}
/** What an address names; anything it doesn't know is Home. */
export function spotAt(hash: string): Spot {
  const [first = '', second, third] = hash.replace(/^#\/?/, '').split('/'); const home: Spot = { place: 'home', open: null, add: false, addKind: null, addProvider: null };
  if (first === 'add') return { ...home, place: kindOr(second) ?? 'accounts', add: true, addKind: kindOr(second), addProvider: providerOr(third)?.id ?? null };
  if (!PLACES.includes(first)) return home;
  return { ...home, place: first as Place, open: providerOr(second)?.category === first ? second! : null };
}
