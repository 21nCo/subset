<script lang="ts">
  import { DENSITIES } from './look.js';
  import type { Appearance } from '@subset.dev/ui';
  import AppearancePanel from '@subset.dev/ui/components/AppearancePanel.svelte';
  import AppearanceRow from '@subset.dev/ui/components/AppearanceRow.svelte';
  import SegmentedControl from '@subset.dev/ui/components/SegmentedControl.svelte';
  import CardSettings from './CardSettings.svelte';
  import type { UsageStore } from './store.svelte.js';
  let { store, appearance = $bindable(), open = $bindable(false), inline = true }: { store: UsageStore; appearance: Appearance; open?: boolean; inline?: boolean } = $props();
</script>

<AppearancePanel bind:appearance bind:open {inline}>
  {#snippet rows()}
    <AppearanceRow label="Density">
      <SegmentedControl label="Density" hideLabel options={[...DENSITIES]} value={store.density} onchange={(value) => store.setDensity(value)} />
    </AppearanceRow>
  {/snippet}
  <CardSettings {store} />
</AppearancePanel>
