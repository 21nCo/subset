<!-- A full-width pressable row: rail items, list rows and links into a detail. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  interface Props extends HTMLButtonAttributes { selected?: boolean; children: Snippet }
  let { selected = false, children, type = 'button', class: className = '', ...rest }: Props = $props();
</script>

<button {type} class={['ui-list-button', className, { selected }]} {...rest}>{@render children()}</button>

<style>
  .ui-list-button { display: flex; align-items: center; gap: var(--ui-space-2); width: 100%; min-width: 0; box-sizing: border-box; padding: var(--ui-space-2); font: inherit; text-align: left; color: inherit; background: none; border: 0; border-radius: var(--ui-radius-control); cursor: pointer; }
  .ui-list-button:hover { background: var(--ui-color-surface-hover); }
  .ui-list-button:disabled { cursor: default; color: var(--ui-color-text-muted); background: none; }
  .selected, .selected:hover { background: var(--ui-color-accent-soft); color: var(--ui-color-accent-on-soft); }
</style>
