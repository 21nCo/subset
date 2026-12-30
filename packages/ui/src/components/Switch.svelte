<!-- An on or off setting that applies at once. -->
<script lang="ts">
  let { checked = $bindable(), label, disabled = false, onchange }: { checked: boolean; /** The accessible name; the visible label sits beside the switch. */ label: string; disabled?: boolean; onchange?: (checked: boolean) => void } = $props();
</script>

<button type="button" role="switch" class="ui-switch" aria-checked={checked} aria-label={label} {disabled} onclick={() => { checked = !checked; onchange?.(checked); }}><span></span></button>

<style>
  .ui-switch { flex: none; position: relative; width: 2.25rem; height: 1.25rem; padding: 0; border: 0; border-radius: var(--ui-radius-pill); background: var(--ui-color-text-disabled); cursor: pointer; transition: background .15s; }
  .ui-switch span { position: absolute; top: 2px; left: 2px; width: 1rem; height: 1rem; border-radius: 50%; background: #fff; box-shadow: var(--ui-shadow-raised); transition: transform .15s; }
  .ui-switch[aria-checked='true'] { background: var(--ui-color-accent-solid); } .ui-switch[aria-checked='true'] span { transform: translateX(1rem); background: var(--ui-color-accent-contrast); } .ui-switch:disabled { opacity: .5; cursor: default; }
  @media (prefers-reduced-motion: reduce) { .ui-switch, .ui-switch span { transition: none; } }
  @media (forced-colors: active) { .ui-switch { border: 1px solid ButtonText; } .ui-switch span { background: ButtonText; } .ui-switch[aria-checked='true'] span { background: Highlight; } }
</style>
