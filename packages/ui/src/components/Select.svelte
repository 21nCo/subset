<!-- A labelled native select. -->
<script lang="ts" generics="T extends string">
  import CaretDownIcon from 'phosphor-svelte/lib/CaretDownIcon';
  import Icon from './Icon.svelte';
  interface Props { label: string; value: T; options: Array<{ value: T; label: string; group?: string }>; hideLabel?: boolean; onchange?: (value: T) => void }
  let { label, value = $bindable(), options, hideLabel = false, onchange }: Props = $props();
  const id = $props.id();
  const groups = $derived([...new Set(options.map((option) => option.group ?? ''))]);
</script>

<div class="ui-select">
  <label for={id} class={{ hidden: hideLabel }}>{label}</label>
  <span class="box"><select {id} bind:value onchange={() => onchange?.(value)}>
    {#each groups as group (group)}
      {#if group}<optgroup label={group}>{#each options.filter((option) => option.group === group) as option (option.value)}<option value={option.value}>{option.label}</option>{/each}</optgroup>
      {:else}{#each options.filter((option) => !option.group) as option (option.value)}<option value={option.value}>{option.label}</option>{/each}{/if}
    {/each}
  </select><span class="caret"><Icon icon={CaretDownIcon} size={14} weight="bold" /></span></span>
</div>

<style>
  .ui-select { display: grid; gap: var(--ui-space-1); min-width: 0; }
  label { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); }
  .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .box { position: relative; display: grid; } .caret { position: absolute; right: .625rem; top: 50%; display: flex; transform: translateY(-50%); pointer-events: none; color: var(--ui-color-text-secondary); }
  select { appearance: none; height: var(--ui-control-height); max-width: 100%; padding: 0 2rem 0 var(--ui-space-3); text-overflow: ellipsis; font: inherit; color: inherit; background: var(--ui-color-surface-canvas); border: 1px solid var(--ui-color-border-strong); border-radius: var(--ui-radius-control); }
</style>
