<!-- The shared Theme and Colour scheme controls. Apps can insert their own rows and settings. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { MODES, type Appearance, type Mode } from '../appearance.js';
  import AppearanceRow from './AppearanceRow.svelte';
  import SchemePicker from './SchemePicker.svelte';
  import SegmentedControl from './SegmentedControl.svelte';

  interface Props {
    appearance: Appearance;
    onchange?: (next: Appearance) => void;
    rows?: Snippet;
    children?: Snippet;
  }
  let { appearance = $bindable(), onchange, rows, children }: Props = $props();
  const MODE_LABELS: Record<Mode, string> = { system: 'System', light: 'Light', dark: 'Dark' };

  function changeMode(mode: Mode) {
    appearance = { ...appearance, mode };
    onchange?.(appearance);
  }
</script>

<div class="ui-appearance">
  <AppearanceRow label="Theme">
    <SegmentedControl label="Theme" hideLabel options={MODES.map((value) => ({ value, label: MODE_LABELS[value] }))} value={appearance.mode} onchange={changeMode} />
  </AppearanceRow>
  {@render rows?.()}
  <div class="stack"><h3>Colour scheme</h3><SchemePicker bind:appearance {onchange} /></div>
  {@render children?.()}
</div>

<style>
  .ui-appearance { display: grid; gap: var(--ui-space-6); }
  .stack { display: grid; gap: var(--ui-space-3); }
  h3 { margin: 0; font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); }
</style>
