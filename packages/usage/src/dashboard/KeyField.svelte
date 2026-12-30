<!-- The field a key is pasted into. It shows dots only. After an error about the key, all of it is selected, so the next paste replaces it. -->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import TextField from '@subset.dev/ui/components/TextField.svelte';
  import { validKey } from './client.js';

  interface Props {
    label: string; word?: string; value: string; hint?: string;
    /** What the provider says against this key. */
    error?: string;
    busy?: boolean; optional?: boolean;
    /** Ready for a paste as soon as it shows. */
    focus?: boolean;
    change?: () => void;
    /** The key is complete: it was pasted, or the field was left. */
    settled?: () => void;
  }
  let { label, word = 'key', value = $bindable(), hint, error, busy = false, optional = false, focus = false, change, settled }: Props = $props();

  let box = $state<HTMLElement>();
  let pasted = false;
  const input = () => box?.querySelector('input');
  // Nothing is selected for this one: it can show while the person still types.
  const odd = $derived(value.trim() && !validKey(value) ? `This can’t be a ${word}: it has a space or another sign in it that no ${word} has.` : undefined);

  $effect(() => { if (untrack(() => focus)) input()?.focus({ preventScroll: true }); });
  $effect(() => {
    // A field that is still disabled can't take the focus.
    if (!error || busy) return;
    void tick().then(() => { input()?.focus({ preventScroll: true }); input()?.select(); });
  });
  async function typed() {
    change?.();
    if (!pasted) return;
    pasted = false;
    await tick();
    settled?.();
  }
</script>

<div bind:this={box}>
  <TextField {label} {optional} type="password" mono bind:value {hint} error={error ?? odd} readonly={busy} placeholder={`Paste the ${word}`}
    autocomplete="new-password" autocapitalize="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore="true"
    onpaste={() => { pasted = true; }} oninput={() => void typed()} onblur={() => settled?.()} />
</div>

<style>
  div :global(small) { text-wrap: pretty; }
</style>
