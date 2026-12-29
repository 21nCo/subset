<script lang="ts">
  import XIcon from 'phosphor-svelte/lib/XIcon';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import { focusPageHeading } from './focus.js';
  import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
  let undo = $state<HTMLElement>();
  let previousUndo: string | null = null;

  $effect.pre(() => {
    const id = store.undoId;
    if (previousUndo && !id && undo?.contains(document.activeElement)) focusPageHeading();
    previousUndo = id;
  });
</script>

<div class="notices">
  {#if store.undoId}
    <div class="toast" role="status" bind:this={undo}>
      <span>{store.undoText}</span>
      <TextLink variant="accent" class="usage-undo" aria-disabled={store.actionBusy} onclick={() => store.undoId && store.show([store.undoId])}>Undo</TextLink>
    </div>
  {/if}
  {#if store.toast}
    <div class="toast" role={store.toastError ? 'alert' : 'status'}>
      <span>{store.toast}</span>
      {#if store.toastError}<IconButton icon={XIcon} size="sm" label="Dismiss" onclick={() => { store.toast = ''; focusPageHeading(); }} />{/if}
    </div>
  {/if}
</div>

<style>
  .notices { position: fixed; display: grid; justify-items: center; gap: var(--ui-space-2); left: 50%; bottom: var(--ui-space-6); z-index: 9; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 2rem); }
  .toast { --ui-color-accent-text: var(--ui-color-surface-canvas); display: flex; align-items: center; gap: var(--ui-space-4); box-sizing: border-box; max-width: 100%; padding: var(--ui-space-3) var(--ui-space-4); border-radius: var(--ui-radius-control); background: var(--ui-color-text-primary); color: var(--ui-color-surface-canvas); box-shadow: var(--ui-shadow-overlay); overflow-wrap: anywhere; }
  .toast :global(button) { flex: none; }
  .toast :global(.usage-undo) { text-decoration: underline; text-underline-offset: 3px; }
  .toast :global(.usage-undo:focus-visible) { outline: 2px solid currentColor; outline-offset: 3px; box-shadow: none; }
</style>
