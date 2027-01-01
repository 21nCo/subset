<script lang="ts">
  import type { Snippet } from 'svelte';
  let { label, children }: { label: string; children: Snippet } = $props();
</script>

<div><h3>{label}</h3>{@render children()}</div>

<style>
  div { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-4); }
  h3 { margin: 0; font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); }
</style>
