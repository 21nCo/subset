<!-- The colour scheme families as one row of small swatches, for a settings row. -->
<script lang="ts">
  import type { Appearance } from '../appearance.js';
  import { SCHEME_FAMILIES, type SchemeFamily } from '../schemes.js';
  let { appearance = $bindable(), label = 'Colour scheme', families = SCHEME_FAMILIES, onchange }: { appearance: Appearance; label?: string; /** For an app that shows its own colours for a family. */ families?: readonly SchemeFamily[]; onchange?: (next: Appearance) => void } = $props();
  const name = $props.id();
</script>

<div class="ui-schemes" role="radiogroup" aria-label={label}>
  {#each families as family (family.id)}<label>
    <input type="radio" {name} value={family.id} checked={appearance.family === family.id} onchange={() => { appearance = { ...appearance, family: family.id }; onchange?.(appearance); }} />
    <span class="swatch" aria-hidden="true">{#each [family.light, family.dark] as scheme}<i style:background={scheme.colors['surface-canvas']}><b style:background={scheme.colors['accent-solid']}></b></i>{/each}</span>{family.label}
  </label>{/each}
</div>

<style>
  .ui-schemes { display: flex; flex-wrap: wrap; gap: var(--ui-space-1) .4375rem; }
  label { position: relative; display: grid; justify-items: center; gap: var(--ui-space-1); font-size: var(--ui-font-size-xs); color: var(--ui-color-text-secondary); cursor: pointer; } input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
  .swatch { display: flex; width: 2.5rem; height: 1.375rem; overflow: hidden; border-radius: var(--ui-radius-control); box-shadow: 0 0 0 1px var(--ui-color-border-strong); } i { flex: 1; display: grid; place-items: center; } b { width: .5rem; height: .5rem; border-radius: 50%; }
  label:hover { color: var(--ui-color-text-primary); } label:has(:checked) { color: var(--ui-color-text-primary); font-weight: var(--ui-font-weight-medium); }
  label:has(:checked) .swatch { box-shadow: 0 0 0 2px var(--ui-color-surface-raised), 0 0 0 4px var(--ui-color-accent-solid); } label:has(:focus-visible) .swatch { outline: 2px solid transparent; box-shadow: var(--ui-focus-ring); }
  @media (forced-colors: active) { label:has(:checked) .swatch { outline: 2px solid Highlight; outline-offset: 2px; } }
</style>
