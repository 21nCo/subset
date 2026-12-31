<!-- One choice of a set, shown as a small picture with its name. Put the tiles in an element with `role="radiogroup"` and give them one `name`. -->
<script lang="ts" generics="T extends string">
  import type { Snippet } from 'svelte';
  let { name, value, label, group = $bindable(), children }: { /** Shared by every tile of the set. */ name: string; value: T; label: string; /** The chosen value. */ group: T; /** The picture; hidden from assistive technology, which reads the label. */ children: Snippet } = $props();
</script>

<label class="ui-picture-tile"><input type="radio" {name} {value} bind:group /><span class="picture" aria-hidden="true">{@render children()}</span>{label}</label>

<style>
  .ui-picture-tile { position: relative; display: grid; justify-items: center; gap: var(--ui-space-2); min-width: 0; padding: var(--ui-space-3) var(--ui-space-2) var(--ui-space-2); font-size: var(--ui-font-size-xs); color: var(--ui-color-text-secondary); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-control); background: var(--ui-color-surface-raised); cursor: pointer; } .ui-picture-tile:hover { background: var(--ui-color-surface-hover); }
  input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; } .picture { display: grid; place-items: center; width: 100%; height: 1.75rem; }
  .ui-picture-tile:has(:checked) { color: var(--ui-color-text-primary); font-weight: var(--ui-font-weight-medium); border-color: var(--ui-color-accent-solid); box-shadow: inset 0 0 0 1px var(--ui-color-accent-solid); } .ui-picture-tile:has(:focus-visible) { outline: 2px solid transparent; box-shadow: var(--ui-focus-ring); }
  @media (forced-colors: active) { .ui-picture-tile:has(:checked) { outline: 2px solid Highlight; outline-offset: -2px; } .ui-picture-tile:has(:focus-visible) { outline: 2px solid CanvasText; outline-offset: 2px; } }
</style>
