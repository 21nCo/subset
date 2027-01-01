# @subset.dev/ui

The shared UI foundation for Subset's web views: design tokens as CSS custom properties, colour schemes, the fixed Subset typeface and shape, an appearance model, and a small set of Svelte 5 primitives. The rules for using it are in [AGENTS.md](../../AGENTS.md#web-ui-conventions). It is a private workspace; views import its Svelte components from source and hosts import its stylesheets.

## Use

In a host (an `apps/*` entry, or a view's MCP App entry):

```ts
import '@21n/fonts/styles.css';      // Twenty One Native, bundled
import '@subset.dev/ui/base.css';    // fixed type, spacing and shape tokens
import '@subset.dev/ui/schemes.css'; // colour tokens for every scheme family, light and dark
```

On the view's root element:

```svelte
<script lang="ts">
  import { appearanceAttributes, parseAppearance } from '@subset.dev/ui';
  let appearance = $state(parseAppearance(storedText));
</script>

<div class="ui-root" {...appearanceAttributes(appearance)}>…</div>
```

Components: `import Button from '@subset.dev/ui/components/Button.svelte'` (also `IconButton`, `Card`, `Pill`, `SegmentedControl`, `Menu`, `MenuItem`, `Dialog`, `Icon`, `AppearancePicker`). Added for the Usage dashboard: `TextField`, `Select`, `Chip`, `Switch`, `SchemePicker`, `ListButton`, `placement="end"` on `Dialog`, `form` on `Menu` (the panel holds settings and stays open while they change; every menu opens on its other side when the window’s edge would cut it; `--ui-menu-width` sets its width), `size="sm"` on `SegmentedControl`, and:

| Component | For |
| --- | --- |
| `TextLink` | A link or action inside text. `variant`: `dotted` opens details, `accent` is the next step, `quiet` is a heading that leads somewhere. With `href` it is a real link in a new tab. |
| `NavItem` | An entry of an app menu or a list of sections: icon or `lead`, name, count (`meta`). `current` marks the open one, `compact` shows only the icon. An app can set the open tile's surface with `--ui-nav-current`. |
| `PictureTile` | One choice of a set, shown as a small picture with its name. Needs a `role="radiogroup"` parent and a shared `name`. |
| `Tooltips` | Hints on hover and keyboard focus. Mount it once inside `ui-root`; elements carry `data-ui-tip="…"`, and text cut off with an ellipsis shows in full by itself. It takes over `title` too, so `IconButton` needs no change, and an app without it keeps the browser's own hints. |
| `HeatCell` | One square of an activity grid. `level` from 0 to 1, and a `label` that says what it stands for. |

`npm run gallery --workspace=@subset.dev/ui` serves a page with every primitive, the appearance picker, and every scheme family in light and dark (development only; never built or shipped).

For each local tool, use `AppearancePanel`, `rememberAppearance`, the shared default scheme and `SiteFooter`, with app-specific settings supplied as snippets. Use `@subset.dev/local-access` for the page’s short name, one-time link and **Use this browser** flow at the plain address.

## Tokens

| Group | Custom properties |
| --- | --- |
| Surfaces | `--ui-color-surface-canvas`, `-raised`, `-sunken`, `-overlay`, `-hover` |
| Text | `--ui-color-text-primary`, `-secondary`, `-muted`, `-disabled` |
| Borders | `--ui-color-border-subtle`, `-default`, `-strong` |
| Accent | `--ui-color-accent-solid`, `-subtle`, `-soft`, `-contrast` (text on solid), `-on-soft` (text on soft), `-text` (accent-coloured text) |
| Tones | `--ui-color-secondary-*`, `--ui-color-success-*`, `--ui-color-danger-*`: `solid` and `subtle` fills, `contrast` (text on solid), `text` (tone-coloured text); success and danger also `on-subtle` |
| App chrome | `--ui-color-frame-surface`, `-text`, `-border`, `-accent` |
| Type | `--ui-font-family`, `--ui-font-size-xs…xl`, `--ui-font-weight-light\|regular\|medium\|bold` |
| Space and shape | `--ui-space-1…6`, `--ui-space-8`, `--ui-radius-control` (0.375rem), `--ui-radius-panel` (0.75rem), `--ui-radius-tab`, `--ui-radius-pill`, `--ui-shell-gap`, `--ui-control-height` |
| Effects | `--ui-focus-ring`, `--ui-shadow-raised`, `--ui-shadow-overlay` |

Names follow uifn's semantic vocabulary (`color.surface.*`, `color.text.*`, `color.border.*`, `color.accent.*`, `radius.*`) with a `--ui-` prefix, so a later move onto uifn's tokens is a prefix change rather than a redesign.

## Colour schemes

`src/schemes/nucleum.json` is Nucleum's scheme data (`21nCo/nucleum` `client/theme/colorschemes.json` at `453e627`, PR #637 / TIDY-511) for the schemes Subset uses, copied without changes. `src/schemes.ts` maps Nucleum's palette slots onto the tokens:

| Token | Nucleum slot |
| --- | --- |
| `surface-canvas` / `-raised` / `-sunken` / `-hover`, and `-overlay` | `bgs1` / `bgs2` / `bgs3` / `bgs4`, and `bgs1` (bgs1 is the base; each higher slot is one level of nesting, as Nucleum's `bg(parentBgIndex)`) |
| `text-primary` / `-secondary` / `-muted` / `-disabled` | `fgs1` / `fgs2` / `fgs3` / `fgs4` |
| `border-subtle` / `-default` / `-strong` | `brs2` / `brs3` / `brs4` |
| `accent-solid` / `-subtle` / `-soft` | `aps1` / `aps2` / `aps3`; `accent-contrast` is the first of white, near-black and black that reaches 4.5:1 on `aps1` (Nucleum has no content on-accent slot; `fonaps3` belongs to the frame palette); the `on-*` text tokens are the first of the scheme's primary text, white, near-black and black that reaches 4.5:1 on their tone (in Oxide and Solarized dark the subtle tones are light) |
| `secondary-*`, `success-*`, `danger-*` | `ass1–2`, `ags1–2`, `ars1–2` |
| `frame-*` | Nucleum's frame palette (`fbgs1`, `ffgs1`, `fbrs3`, `faps1`) when the scheme has one (Graphite), else the content slots |

Each family pairs a light and a dark scheme. **Default** uses Usage’s blue accent in both modes. **Mono**, **Graphite** and **Solarized** use their paired Nucleum schemes.

**Contrast.** The scheme tests check every Subset palette.

* `text-primary` must reach 4.5:1 on every surface (canvas, raised, sunken, hover, overlay); `text-secondary` 4.5:1 and `text-muted` 3:1 on every resting surface (hovered controls switch to primary text). A slot that falls short keeps its hue and saturation and moves in lightness, away from the surfaces, until it passes (`ensureContrast`). `schemeAdjustments()` lists every such change, and the tests pin the list. Today only Solarized dark changes (its three text slots), which should be raised upstream.
* Tone fills (`-solid`) are never used as text. `-text` tokens are the tone moved until it reaches 4.5:1 on every surface; `-contrast`, `-on-soft` and `-on-subtle` are the first candidate that reaches 4.5:1 on that fill: for `-on-soft` and `-on-subtle` the scheme's primary text, then white, near-black and black; for `-contrast` white, near-black and black.

`npm run schemes --workspace=@subset.dev/ui` regenerates `src/styles/schemes.css`; the tests fail when the checked-in file is stale. `data-ui-mode="system"` follows `prefers-color-scheme` in CSS, with no script.

## Appearance

Subset fixes the typeface (Twenty One Native) and the shape (Nucleum's semi-rounded app style, TIDY-492). People choose a scheme family and `system`, `light` or `dark`. `parseAppearance` reads a stored value and replaces anything unknown or malformed with the defaults (Default, system); `serializeAppearance` writes one. Standalone hosts use `rememberAppearance` with their own storage key and parser. The helper reads and writes `localStorage` when available, so each browser origin keeps its own choices.

## Superfunctions and Nucleum reuse review

Reviewed on 2026-11-12:

- **uifn** (`21nCo/superfunctions` `dev` at `f7ef86f3d`; npm `@uifn/tokens@0.0.1`, `@uifn/theme@0.0.1`, `@uifn/components-svelte@0.0.1`, `@uifn/svelte@0.0.3`). The web packages are Svelte 5 and CSP-safe, but they are pre-1.0, unchanged since their 2026-09-02 publish, untried inside MCP App iframes, and style through one whole-catalog stylesheet; current uifn work is the SwiftUI layer (UIF-21…28). uifn ships no font or icon set and has no shape or typeface axis outside its React-only registry presets, which load fonts from Google. **Package/version used: none.** Subset adopts uifn's token vocabulary only; revisit when UIF-3 (web primitives for production) and UIF-8 (tree-shakable core) ship.
- **Nucleum** (`21nCo/nucleum` `dev` at `6e7ebfd0f`, open PRs #636, #637, #638). Its theming runs through Tailwind 3 and `tailwindcss-themer` and its `@21n/ui` components are Tailwind-class based, so neither is reusable as code here. Reused as data and design: the colour schemes, the scheme families, the semi-rounded shape values and the token nesting model.

Checked again on 2026-12-28 for `TextLink`, `NavItem`, `PictureTile` and `HeatCell`: `@uifn/components-svelte@0.0.33` has no text link, menu entry, picture choice or activity grid. It has a `tooltip`; `Tooltips` stays local until Subset moves onto uifn. Its closest parts are `radio-group`, `breadcrumb` and `navigation-menu` (a site header with panels). **Package/version used: none.**

The dialog accepts an `actions` snippet beside its close button. `IconButton` supports `variant="danger"` and `NavItem` accepts `--ui-nav-height` for spacing. The gallery shows the dialog actions and danger icon button. Subset keeps these options on its existing components. The Superfunctions dev checkout has dialog and button parts in `@uifn/components-svelte@0.0.49`.

## Verification

`npm test --workspace=@subset.dev/ui` builds the module and checks that every scheme defines every token, that every text colour reaches its contrast target on every surface it can sit on and on every tone it is drawn over, that the list of departures from Nucleum's colours is the expected one, that the mapping covers every token, that appearance parsing falls back to defaults, and that `schemes.css` is current. `npm run check --workspace=@subset.dev/ui` type-checks the module and every component with `svelte-check --fail-on-warnings`.
