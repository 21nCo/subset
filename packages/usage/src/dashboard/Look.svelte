<!-- Every look setting: the theme, the colour scheme and how cards show limits, for all kinds of service or for one. Each change shows in the app at once. In Nucleum's order: switches and short choices beside their label, pictures under it. -->
<script lang="ts">
  import { DENSITIES } from './look.js';
  import { MODES, type Appearance } from '@subset.dev/ui';
  import SchemePicker from '@subset.dev/ui/components/SchemePicker.svelte'; import SegmentedControl from '@subset.dev/ui/components/SegmentedControl.svelte';
  import CardSettings from './CardSettings.svelte'; import { USAGE_FAMILIES } from './schemes.js'; import type { UsageStore } from './store.svelte.js';
  let { store, appearance = $bindable() }: { store: UsageStore; appearance: Appearance } = $props();
  const MODE = { system: 'System', light: 'Light', dark: 'Dark' };
</script>

<div class="look">
  <div class="line"><h3>Theme</h3><SegmentedControl label="Theme" hideLabel options={MODES.map((value) => ({ value, label: MODE[value] }))} value={appearance.mode} onchange={(value) => { appearance = { ...appearance, mode: value }; }} /></div>
  <div class="line"><h3>Density</h3><SegmentedControl label="Density" hideLabel options={[...DENSITIES]} value={store.density} onchange={(value) => store.setDensity(value)} /></div>
  <div class="stack"><h3>Colour scheme</h3><SchemePicker bind:appearance families={USAGE_FAMILIES} /></div>
  <CardSettings {store} />
</div>

<style>
  .look { display: grid; gap: var(--ui-space-6); } .line { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-4); } .stack { display: grid; gap: var(--ui-space-3); }
  h3 { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); }
</style>
