<!-- One square of an activity grid. `level` (0 to 1) sets how strong its colour is. It takes focus, so its details can be read without a pointer; `label` says them. -->
<script lang="ts">
  import type { HTMLButtonAttributes } from 'svelte/elements';
  interface Props extends HTMLButtonAttributes { level: number; label: string; active?: boolean }
  let { level, label, active = false, type = 'button', class: className = '', ...rest }: Props = $props();
</script>

<button {type} aria-label={label} {...rest} class={['ui-heat-cell', className, { active }]} style:--ui-heat-level={`${Math.round(Math.min(1, Math.max(0, level)) * 100)}%`}></button>

<style>
  .ui-heat-cell { min-width: 0; padding: 0; font: inherit; border: 0; border-radius: 3px; cursor: default; background: color-mix(in srgb, var(--ui-color-accent-solid) var(--ui-heat-level), var(--ui-color-border-default)); }
  .active { outline: 2px solid var(--ui-color-text-secondary); outline-offset: 1px; } .ui-heat-cell:focus-visible { outline: 2px solid transparent; box-shadow: var(--ui-focus-ring); }
  @media (forced-colors: active) { .ui-heat-cell { border: 1px solid CanvasText; } }
</style>
