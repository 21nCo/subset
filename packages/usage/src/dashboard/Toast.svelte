<script lang="ts">
  import XIcon from 'phosphor-svelte/lib/XIcon';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import { focusPageHeading } from './focus.js';
  import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
  let toast = $state<HTMLElement>();

  $effect(() => {
    const link = store.undoId && toast?.querySelector('.usage-undo');
    if (link) return () => { if (document.activeElement === link) focusPageHeading(); };
  });
</script>

<div class="toast" class:on={!!store.toast} role={store.toastError ? 'alert' : 'status'} bind:this={toast}>
  {#if store.toast}
    <span>{store.toast}</span>
    {#if store.undoId}
      <TextLink variant="accent" class="usage-undo" aria-disabled={store.actionBusy} onclick={() => store.undoId && store.show([store.undoId])}>Undo</TextLink>
    {:else if store.toastError}
      <IconButton icon={XIcon} size="sm" label="Dismiss" onclick={() => { store.toast = ''; focusPageHeading(); }} />
    {/if}
  {/if}
</div>

<style>
  .toast { --ui-color-accent-text: var(--ui-color-surface-canvas); display: flex; align-items: center; gap: var(--ui-space-4); }
  .toast:not(.on) { position: absolute; width: 0; height: 0; overflow: hidden; }
  .on { position: fixed; left: 50%; bottom: var(--ui-space-6); z-index: 9; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 2rem); box-sizing: border-box; padding: var(--ui-space-3) var(--ui-space-4); border-radius: var(--ui-radius-control); background: var(--ui-color-text-primary); color: var(--ui-color-surface-canvas); box-shadow: var(--ui-shadow-overlay); overflow-wrap: anywhere; }
  .on :global(button) { flex: none; }
  .on :global(.usage-undo) { text-decoration: underline; text-underline-offset: 3px; }
  .on :global(.usage-undo:focus-visible) { outline: 2px solid currentColor; outline-offset: 3px; box-shadow: none; }
</style>
