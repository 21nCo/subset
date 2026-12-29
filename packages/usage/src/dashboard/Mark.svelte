<script lang="ts">
  import ProviderIcon from '../ProviderIcon.svelte';
  import { providerLogos } from '../provider-logos.js';
  import { provider } from './model.js';
  let { id, size = 20, tile = false }: { id: string; size?: number; tile?: boolean } = $props();
  const item = $derived(provider(id));
  const full = $derived(!!providerLogos[item.id]?.fullBleed);
  const inner = $derived(tile && !full ? Math.round(size * .58) : size);
</script>

<span class="mark" class:tile class:full style={`--s:${size}px`} aria-hidden="true">
  <ProviderIcon provider={item.id} size={inner} bare />
</span>

<style>
  .mark { flex: none; display: inline-grid; place-items: center; width: var(--s); height: var(--s); color: var(--ui-color-text-primary); }
  .tile { border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-control); background: var(--ui-color-surface-canvas); }
  .full { overflow: hidden; border-radius: 3px; box-shadow: 0 0 0 1px var(--ui-usage-logo); } .full.tile { border-color: var(--ui-usage-logo); border-radius: var(--ui-radius-control); background: none; box-shadow: none; }
  .mark { --text: var(--ui-color-text-primary); } .mark :global(svg) { fill: currentColor; }
</style>
