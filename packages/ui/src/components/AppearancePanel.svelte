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
    rows?: Snippet;
    children?: Snippet;
  }

  let { appearance = $bindable(), open = $bindable(false), inline = false, onchange, rows, children }: Props = $props();
</script>

{#snippet picker()}
  <AppearancePicker bind:appearance {onchange} {rows} {children} />
{/snippet}
{#if inline}
  {@render picker()}
{:else if open}
  <div class="beside"><Dialog title="Appearance" placement="end" width="23rem" bind:open>{@render picker()}</Dialog></div>
{/if}

<style>
  .beside :global(dialog)::backdrop { background: transparent; }
</style>
