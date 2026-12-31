<!-- A pressable filter chip with an optional count or total. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  let { pressed = false, meta, onclick, children }: { pressed?: boolean; meta?: string; onclick?: () => void; children: Snippet } = $props();
</script>

<button type="button" class="ui-chip" aria-pressed={pressed} {onclick}>{@render children()}{#if meta}<span>{meta}</span>{/if}</button>

<style>
  .ui-chip { flex: none; display: inline-flex; align-items: center; gap: var(--ui-space-2); height: 2rem; padding: 0 var(--ui-space-3); font: inherit; font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-secondary); background: var(--ui-color-surface-canvas); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-pill); cursor: pointer; white-space: nowrap; }
  .ui-chip:hover { color: var(--ui-color-text-primary); background: var(--ui-color-surface-hover); }
  .ui-chip span { font-weight: var(--ui-font-weight-regular); color: var(--ui-color-text-muted); font-variant-numeric: tabular-nums; }
  .ui-chip[aria-pressed='true'], .ui-chip[aria-pressed='true'] span { color: var(--ui-color-surface-canvas); }
  .ui-chip[aria-pressed='true'] { background: var(--ui-color-text-primary); border-color: var(--ui-color-text-primary); }
</style>
