<!--
  A modal dialog on the native <dialog> element (focus trap, Escape and the top layer come from the browser).
  `open` is bindable; closing by Escape, the close button or a backdrop click sets it false.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import XIcon from 'phosphor-svelte/lib/XIcon';
  import IconButton from './IconButton.svelte';

  interface Props {
    title: string;
    open?: boolean;
    width?: string;
    /** Give the dialog title initial focus when the leading controls perform actions. */
    focusTitle?: boolean;
    /** `end` docks the panel to the right edge at full height, for forms beside the page they change; `start` docks it to the left, for a menu drawer. */
    placement?: 'center' | 'start' | 'end';
    onclose?: () => void;
    /** A mark before the title, such as the app's logo in its menu drawer. */
    lead?: Snippet;
    /** What can be done with the thing the dialog shows, at the right of the title and before the close button. */
    actions?: Snippet;
    children: Snippet;
    footer?: Snippet;
  }

  let { title, open = $bindable(false), width = '32rem', focusTitle = false, placement = 'center', onclose, lead, actions, children, footer }: Props = $props();
  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();
  // A click closes the dialog only when the press also began on the backdrop, so a drag (selecting text in a
  // field, say) that ends outside the panel keeps it open.
  let pressedBackdrop = false;

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      if (focusTitle) dialog.querySelector('h2')?.focus({ preventScroll: true });
    }
    else if (!open && dialog.open) dialog.close();
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={dialog}
  class={['ui-dialog', { end: placement === 'end', start: placement === 'start' }]}
  style:--ui-dialog-width={width}
  aria-labelledby={titleId}
  onclose={() => {
    // The close event is queued as a task, so it can arrive after the dialog was closed and reopened in the
    // same turn; only a dialog that is still closed should clear `open`.
    if (!dialog?.open) { open = false; onclose?.(); }
  }}
  onpointerdown={(event) => (pressedBackdrop = event.target === dialog)}
  onclick={(event) => {
    if (pressedBackdrop && event.target === dialog) open = false;
    pressedBackdrop = false;
  }}
>
  <div class="panel">
    <header>
      {#if lead}{@render lead()}{/if}
      <h2 id={titleId} tabindex={focusTitle ? -1 : undefined}>{title}</h2>
      {#if actions}<div class="actions">{@render actions()}</div>{/if}
      <IconButton icon={XIcon} label="Close" variant="ghost" size="sm" onclick={() => (open = false)} />
    </header>
    <div class="body">{@render children()}</div>
    {#if footer}<footer>{@render footer()}</footer>{/if}
  </div>
</dialog>

<style>
  .ui-dialog {
    width: min(var(--ui-dialog-width), calc(100vw - 2rem));
    max-height: calc(100dvh - 3rem);
    padding: 0;
    color: var(--ui-color-text-primary);
    background: var(--ui-color-surface-overlay);
    border: 1px solid var(--ui-color-border-subtle);
    border-radius: var(--ui-radius-panel);
    box-shadow: var(--ui-shadow-overlay);
    font: inherit;
  }
  .ui-dialog::backdrop { background: rgb(0 0 0 / 40%); }
  .ui-dialog.end { height: 100dvh; max-height: 100dvh; margin: 0 0 0 auto; border-radius: var(--ui-radius-panel) 0 0 var(--ui-radius-panel); }
  .ui-dialog.start { height: 100dvh; max-height: 100dvh; margin: 0 auto 0 0; border-radius: 0 var(--ui-radius-panel) var(--ui-radius-panel) 0; }
  .panel { display: grid; gap: var(--ui-space-4); padding: var(--ui-space-5); }
  header { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-3); }
  h2 { flex: 1; margin: 0; font-size: var(--ui-font-size-lg); font-weight: var(--ui-font-weight-bold); }
  .actions { flex: none; display: flex; align-items: center; gap: var(--ui-space-2); }
  footer { display: flex; justify-content: flex-end; gap: var(--ui-space-2); }
</style>
