/** How wide an account is on the cards. */
export const TILE_SIZES = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
] as const;
export type TileSize = (typeof TILE_SIZES)[number]['value'];

/** The least width of a column with the space beside it: on a page with whole cards, and for the short cards on Home. Nothing narrower than Medium leaves room for names there, so Small is the same. */
const PAGE = { small: 220, medium: 276, large: 360 };
const HOME = { small: 160, medium: 160, large: 208 };

/**
 * How many columns a page has. It follows from the page's width and the chosen size, never from how many accounts a provider has.
 * `width` must not depend on the density, or the density would change the number of columns.
 */
export const columns = (width: number, size: TileSize, brief = false) =>
  Math.max(1, Math.floor(width / (brief ? HOME : PAGE)[size]));

/** A provider is as many columns wide as it has accounts, up to the full row. */
export const columnsOf = (accounts: number, cols: number) => Math.min(cols, Math.max(1, accounts));

/** The empty places after the last account of a card. */
export const emptyPlaces = (accounts: number, per: number) => (per - accounts % per) % per;
