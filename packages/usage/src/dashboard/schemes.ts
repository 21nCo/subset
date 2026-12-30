import { SCHEME_FAMILIES, type SchemeFamily } from '@subset.dev/ui';
/** Usage keeps one accent in light and dark: its Default is blue in both, on neutral dark surfaces. `tokens.css` sets the colours; these two are for the picker's swatch. */
export const USAGE_FAMILIES: readonly SchemeFamily[] = SCHEME_FAMILIES.map((family) => family.id === 'default' ? { ...family, dark: { ...family.dark, colors: { ...family.dark.colors, 'surface-canvas': 'hsl(240 5% 7%)', 'accent-solid': 'hsl(217 72% 52%)' } } } : family);
