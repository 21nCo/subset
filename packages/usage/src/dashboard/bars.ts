import { getContext, setContext } from 'svelte';
import { TILE_SIZES, type TileSize } from './tiles.js';
/** How a limit is drawn. Every style shows the same share in the same tone; only its form differs. */
export const BAR_STYLES = [{ id: 'segments', name: 'Segments' }, { id: 'solid', name: 'Solid' }, { id: 'line', name: 'Line' }, { id: 'dots', name: 'Dots' }, { id: 'ticks', name: 'Ticks' }, { id: 'ring', name: 'Ring' }] as const;
export type BarStyle = (typeof BAR_STYLES)[number]['id'];
export const barStyleOr = (value: unknown): BarStyle => BAR_STYLES.find((style) => style.id === value)?.id ?? 'segments';
/** Where the small styles sit on a card: ticks in the label's line, dots beside the limit's two lines, and rings in pairs, two limits side by side with the figure inside. */
export const placeOf = (style: BarStyle) => style === 'ring' ? 'pairs' : style === 'ticks' ? 'inline' : style === 'dots' ? 'side' : null;
/** What a kind of service can show in its own way: how limits are drawn, used or left, the trend charts, and how wide an account is. */
export interface CardLook { bars: BarStyle; percent: 'used' | 'left'; trends: boolean; tileSize: TileSize }
/** The parts of a stored look that this version knows. */
export function lookOr(value: unknown): Partial<CardLook> {
  const kept = (typeof value === 'object' && value ? value : {}) as Record<string, unknown>; const out: Partial<CardLook> = {};
  if (BAR_STYLES.some((style) => style.id === kept.bars)) out.bars = kept.bars as BarStyle;
  if (kept.percent === 'used' || kept.percent === 'left') out.percent = kept.percent;
  if (typeof kept.trends === 'boolean') out.trends = kept.trends;
  if (kept.tileSize !== undefined) out.tileSize = TILE_SIZES.find(({ value }) => value === kept.tileSize)?.value ?? 'medium';
  return out;
}
interface Bars { readonly style: BarStyle }
const KEY = Symbol('bars');
/** The app sets its choice, and a card sets the one of its kind; every meter below follows the nearest. */
export const provideBars = (bars: Bars) => setContext(KEY, bars);
export const chosenBars = () => getContext<Bars | undefined>(KEY);
