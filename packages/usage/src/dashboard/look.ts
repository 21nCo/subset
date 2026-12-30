import { DEFAULT_APPEARANCE, modeOrDefault, parseAppearance, serializeAppearance, type Appearance } from '@subset.dev/ui';
import { CATEGORIES, PROVIDERS, type Category } from './model.js';
import { lookOr, type CardLook } from './bars.js';
import { ORDERS, type Order } from './order.js';

export const DENSITIES = [
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'compact', label: 'Compact' },
] as const;
export type Density = (typeof DENSITIES)[number]['value'];

export interface Look extends CardLook {
  density: Density;
  order: Order;
  money: boolean;
  kinds: Partial<Record<Category, Partial<CardLook>>>;
  off: Record<string, string[]>;
}
export function read(key: string) {
  try { return localStorage.getItem('subset.usage.' + key); } catch { return null; }
}
export function write(key: string, text: string) {
  try { localStorage.setItem('subset.usage.' + key, text); } catch { /* Per-browser preferences are optional. */ }
}
function parse(text: string | null) {
  try { return JSON.parse(text ?? 'null') ?? {}; } catch { return {}; }
}
export const refreshMinutes = (value: string | null) => value && ['0', '5', '15', '30'].includes(value) ? value : '5';
export function oldPins(): string[] {
  const values = parse(read('pinned'));
  return Array.isArray(values) ? values.filter((id): id is string => typeof id === 'string').slice(-50) : [];
}

export function recall(agent: boolean): Look & { appearance: Appearance } {
  const text = read(agent ? 'mcp.look' : 'look');
  const kept = text !== null ? parse(text) : agent
    ? { trends: read('mcp.trends') !== 'false', order: read('mcp.sort') }
    : { percent: read('percentMode') === 'remaining' ? 'left' : 'used', trends: read('showTrends') !== 'false',
        money: read('showCredits') !== 'false', order: read('sort') };
  const look: Look = {
    percent: 'used', bars: 'segments', trends: true, tileSize: 'medium', ...lookOr(kept), money: kept.money !== false,
    density: !agent && kept.density === 'compact' ? 'compact' : 'comfortable',
    order: ORDERS.find((entry) => entry.id === kept.order)?.id ?? 'default', kinds: {}, off: {},
  };
  for (const { id } of CATEGORIES) {
    const own = lookOr(kept.kinds?.[id]);
    for (const key of Object.keys(own) as Array<keyof CardLook>) if (own[key] === look[key]) delete own[key];
    if (Object.keys(own).length) look.kinds[id] = own;
  }
  for (const { id } of PROVIDERS) {
    const parts = kept.off?.[id];
    if (!Array.isArray(parts)) continue;
    const valid = parts.filter((part): part is string => typeof part === 'string' && /^(quota:.+|credit|spend|trend|cap|plan)$/.test(part));
    if (valid.length) look.off[id] = [...new Set(valid)];
  }
  const appearance = agent ? { ...DEFAULT_APPEARANCE } : parseAppearance(read('appearance') ??
    JSON.stringify({ mode: modeOrDefault(read('theme')) }));
  if (text === null) write(agent ? 'mcp.look' : 'look', JSON.stringify(agent ? { ...look, density: undefined } : look));
  if (!agent && read('appearance') === null) write('appearance', serializeAppearance(appearance));
  return { ...look, appearance };
}

export function remember(agent: boolean, look: Omit<Look, 'density'>, appearance: Appearance) {
  if (agent) write('mcp.look', JSON.stringify(look));
  else {
    write('appearance', serializeAppearance(appearance));
    const { density } = parse(read('look'));
    write('look', JSON.stringify({ ...look, density }));
  }
}

export function saveDensity(density: Density) {
  write('look', JSON.stringify({ ...parse(read('look')), density }));
}
