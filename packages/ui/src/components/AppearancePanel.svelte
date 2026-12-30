<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Appearance } from '../appearance.js';
  import AppearancePicker from './AppearancePicker.svelte';
  import Dialog from './Dialog.svelte';

  interface Props {
    appearance: Appearance;
    open?: boolean;
    inline?: boolean;
    onchange?: (next: Appearance) => void;
    onclose?: () => void;
    /** A pointer-opened panel can get a keyboard focus ring from the browser's initial focus. */
    openedByPointer?: boolean;
    rows?: Snippet;
    children?: Snippet;
  }

  let { appearance = $bindable(), open = $bindable(false), inline = false, onchange, onclose, openedByPointer = false, rows, children }: Props = $props();
</script>

{#snippet picker()}
  <AppearancePicker bind:appearance {onchange} {rows} {children} />
{/snippet}
{#if inline}
  {@render picker()}
{:else if open}
  <div class="beside" class:opened-by-pointer={openedByPointer}>
    <Dialog title="Appearance" placement="end" width="23rem" open onclose={() => {
      open = false;
      onclose?.();
    }}>{@render picker()}</Dialog>
  </div>
{/if}

<style>
  .beside :global(dialog)::backdrop { background: transparent; }
  .opened-by-pointer :global(dialog h2:focus) { outline: none; box-shadow: none; }
</style>
