<!-- The short messages at the bottom of the page, with Undo where a change can be taken back. -->
<script lang="ts">
  import XIcon from 'phosphor-svelte/lib/XIcon';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import { focusPageHeading } from './focus.js';
  import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
  let box = $state<HTMLElement>();
  let undo = $state<HTMLElement>();
  let otherWindow = $state(false);
  let closed = $state(0);
  let previousUndo: string | null = null;
  /** Nothing behind or above an open window can be clicked, so a message there has words only. */
  const above = $derived(!!store.detailId || !!store.resetsId || !!store.trendId || otherWindow);

  $effect.pre(() => {
    const id = store.undoId;
    if (previousUndo && !id && undo?.contains(document.activeElement)) focusPageHeading();
    previousUndo = id;
  });
  $effect(() => {
    const again = () => { closed++; };
    document.addEventListener('close', again, true);
    return () => document.removeEventListener('close', again, true);
  });
  // The top layer shows the last one opened in front, so a message is opened again once a window is there.
  $effect(() => {
    const has = !!store.toast || !!store.undoId;
    // Not `above`: it holds the answer from before, so it does not change when the window that was open has closed.
    void [store.detailId, store.resetsId, store.trendId, closed];
    otherWindow = has && !!document.querySelector('dialog[open]');
    if (!box?.showPopover) return;
    const shown = box.matches(':popover-open');
    if (shown && (!has || otherWindow)) box.hidePopover();
    if (has && (!shown || otherWindow)) box.showPopover();
  });
  // Without a button to dismiss it, an error leaves by itself.
  $effect(() => {
    const text = store.toast;
    if (!text || !store.toastError || !above) return;
    const timer = setTimeout(() => { if (store.toast === text) store.toast = ''; }, 8000);
    return () => clearTimeout(timer);
  });
</script>

<div class="notices" popover="manual" bind:this={box}>
  {#if store.undoId}
    <div class="toast" role="status" bind:this={undo}>
      <span>{store.undoText}</span>
      {#if !above}<TextLink variant="accent" class="usage-undo" aria-disabled={store.actionBusy} onclick={() => store.undoId && store.show([store.undoId])}>Undo</TextLink>{/if}
    </div>
  {/if}
  {#if store.toast}
    <div class="toast" role={store.toastError ? 'alert' : 'status'}>
      <span>{store.toast}</span>
      {#if store.toastError && !above}<IconButton icon={XIcon} size="sm" label="Dismiss" onclick={() => { store.toast = ''; focusPageHeading(); }} />{/if}
    </div>
  {/if}
</div>

<style>
  .notices { position: fixed; inset: auto; left: 50%; bottom: var(--ui-space-6); z-index: 9; display: grid; justify-items: center; gap: var(--ui-space-2); box-sizing: border-box; width: max-content; max-width: calc(100vw - 2rem); margin: 0; padding: 0; border: 0; overflow: visible; color: inherit; background: none; transform: translateX(-50%); }
  .toast { --ui-color-accent-text: var(--ui-color-surface-canvas); display: flex; align-items: center; gap: var(--ui-space-4); box-sizing: border-box; max-width: 100%; padding: var(--ui-space-3) var(--ui-space-4); border-radius: var(--ui-radius-control); background: var(--ui-color-text-primary); color: var(--ui-color-surface-canvas); box-shadow: var(--ui-shadow-overlay); overflow-wrap: anywhere; }
  .toast :global(button) { flex: none; }
  .toast :global(.usage-undo) { text-decoration: underline; text-underline-offset: 3px; }
  .toast :global(.usage-undo:focus-visible) { outline: 2px solid currentColor; outline-offset: 3px; box-shadow: none; }
</style>
