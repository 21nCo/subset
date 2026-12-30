<!-- A labelled text input with help and error text. -->
<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';
  interface Props extends Omit<HTMLInputAttributes, 'value'> { label: string; value: string; hint?: string; error?: string; optional?: boolean; hideLabel?: boolean; mono?: boolean }
  let { label, value = $bindable(), hint, error, optional = false, hideLabel = false, mono = false, class: className = '', ...rest }: Props = $props();
  const id = $props.id();
</script>

<div class={`ui-field ${className}`}>
  <label for={id} class={{ hidden: hideLabel }}>{label}{#if optional}<span>optional</span>{/if}</label>
  <input {id} bind:value class={{ mono }} aria-invalid={error ? 'true' : undefined} aria-describedby={hint || error ? `${id}-help` : undefined} autocomplete="off" spellcheck="false" {...rest} />
  {#if error || hint}<small id={`${id}-help`} class={{ error: !!error }}>{error || hint}</small>{/if}
</div>

<style>
  .ui-field { display: grid; gap: var(--ui-space-1); min-width: 0; }
  label { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); }
  label span { margin-left: var(--ui-space-1); font-weight: var(--ui-font-weight-regular); color: var(--ui-color-text-muted); }
  .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  input { width: 100%; box-sizing: border-box; height: var(--ui-control-height); padding: 0 var(--ui-space-3); font: inherit; color: inherit; background: var(--ui-color-surface-canvas); border: 1px solid var(--ui-color-border-strong); border-radius: var(--ui-radius-control); }
  input::placeholder { color: var(--ui-color-text-muted); }
  .mono { font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: var(--ui-font-size-sm); }
  input[aria-invalid] { border-color: var(--ui-color-danger-solid); }
  small { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-secondary); }
  small.error { color: var(--ui-color-danger-text); }
</style>
