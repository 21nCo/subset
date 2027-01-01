<script lang="ts">
  import BrowserGate from '@subset.dev/ui/components/BrowserGate.svelte';
  import BrandMark from '../BrandMark.svelte';
  import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
</script>

<BrowserGate access={store.access} now={store.now} product="Subset Usage" description="show and change your accounts">
  {#snippet mark()}<BrandMark size={32} />{/snippet}
</BrowserGate>
