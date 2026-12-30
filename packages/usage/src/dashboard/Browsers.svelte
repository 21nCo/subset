<script lang="ts">
  import AllowedBrowsers from '@subset.dev/ui/components/AllowedBrowsers.svelte';
  import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
</script>

<AllowedBrowsers access={store.access} now={store.now} product="Subset Usage" />
