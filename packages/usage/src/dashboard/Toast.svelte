<script lang="ts">
  import XIcon from 'phosphor-svelte/lib/XIcon';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
</script>

{#if store.toast}
  <p class="toast" role={store.toastError ? 'alert' : 'status'}>
    {store.toast}
    {#if store.toastError}
      <IconButton icon={XIcon} size="sm" label="Dismiss" onclick={() => { store.toast = ''; }} />
    {/if}
  </p>
{/if}

<style>
  .toast {
    display: flex;
    align-items: center;
    gap: var(--ui-space-3);
    position: fixed;
    left: 50%;
    bottom: var(--ui-space-6);
    transform: translateX(-50%);
    padding: var(--ui-space-3) var(--ui-space-4);
    border-radius: var(--ui-radius-control);
    background: var(--ui-color-text-primary);
    color: var(--ui-color-surface-canvas);
    box-shadow: var(--ui-shadow-overlay);
    z-index: 5;
    overflow-wrap: anywhere;
  }
  .toast :global(button) { flex: none; }
</style>
