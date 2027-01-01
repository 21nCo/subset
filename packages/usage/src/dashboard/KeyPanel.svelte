<!-- In an account's window: paste a new key, or take the key away. The key in use stays until the new one is accepted and saved. -->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import ArrowSquareOutIcon from 'phosphor-svelte/lib/ArrowSquareOutIcon';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import TextField from '@subset.dev/ui/components/TextField.svelte';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import { validKey } from './client.js';
  import KeyField from './KeyField.svelte';
  import KeyNeed from './KeyNeed.svelte';
  import KeyNote from './KeyNote.svelte';
  import { aboutKey, stopText, type KeyStop } from './keys.js';
  import { keyNeed, keyWord, nameOf, needsKey, provider, secondHint, type Account } from './model.js';
  import type { UsageStore } from './store.svelte.js';

  let { account, store, mode, done }: { account: Account; store: UsageStore; mode: 'paste' | 'remove'; done: () => void } = $props();
  const item = $derived(provider(account.provider));
  const word = $derived(keyWord(item.id));
  const words = $derived(store.keys.words);
  const second = $derived(keyNeed(item.id).second);
  const first = $derived(item.credentials[0].slot);
  /** The account could be read when this opened, so there is a key in use to speak of. */
  const works = untrack(() => !needsKey(account));
  const hasSecond = $derived(!!second && (!!account.credentials?.[second.slot] || !!account.keys?.[second.slot] && !account.keys[second.slot].removed));
  let keys = $state<Record<string, string>>(untrack(() => Object.fromEntries(provider(account.provider).credentials.map(({ slot }) => [slot, '']))));
  let scope = $state('');
  let busy = $state(false);
  let stop = $state.raw<KeyStop | null>(null);
  let failed = $state('');
  let ask = $state<HTMLElement>();
  $effect(() => { if (mode === 'remove') ask?.querySelector('button')?.focus(); });

  const filled = $derived(Object.entries(keys).filter(([, key]) => key.trim()));
  /** The second key can be tried only with an ID, and this account has none yet. */
  const scopeField = $derived(second && !account.scope && keys[second.slot].trim() ? item.scopeField : undefined);
  const validScope = $derived(!scopeField || new RegExp(scopeField.pattern).test(scope));
  // With a first key that works, the second one can be saved alone.
  const ready = $derived(filled.length > 0 && filled.every(([, key]) => validKey(key)) && (works || !!keys[first].trim()) && validScope);
  const text = $derived(stop ? `${stopText(item, stop.fail === 'id' ? { ...stop, slot: second?.slot } : stop, words)}${works ? ' The old key is still in use.' : ''}` : '');
  /** The error is about what is in a field, and stands there. */
  const atField = $derived(aboutKey(stop) || !!scopeField && stop?.fail === 'id');
  const errorAt = (slot: string) => aboutKey(stop) && (stop?.slot ?? (keys[first].trim() ? first : second?.slot)) === slot ? text : undefined;

  async function check(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    const form = event.currentTarget as HTMLFormElement;
    busy = true;
    stop = null;
    const result = await store.keys.setKeys(account, Object.fromEntries(filled.map(([slot, key]) => [slot, key.trim()])), scopeField && scope);
    busy = false;
    if (result) {
      stop = result;
      if (result.fail === 'id') {
        await tick();
        form.querySelector<HTMLInputElement>('input[name="scope"]')?.focus();
      }
      return;
    }
    for (const slot of Object.keys(keys)) keys[slot] = '';
    done();
  }
  async function remove() {
    if (busy) return;
    busy = true;
    failed = await store.keys.removeKeys(account);
    busy = false;
    if (!failed) done();
  }
</script>

{#if mode === 'remove'}
  <div class="ask" role="group" aria-label="Remove this key" bind:this={ask}>
    <p><strong>Remove the key of {item.name} · {nameOf(account)}?</strong> Subset deletes it from {words.store}. The account stays, without figures, until you paste a key again. At {item.name} this key keeps working until you delete it there.</p>
    {#if failed}<p class="failed" role="alert">{failed}</p>{/if}
    <span><Button size="sm" aria-disabled={busy} onclick={() => { if (!busy) done(); }}>Keep</Button><Button size="sm" variant="danger" aria-disabled={busy} onclick={() => void remove()}>{busy ? 'Removing…' : 'Remove key'}</Button></span>
  </div>
{:else}
  <form class="paste" aria-label="Paste a new key" onsubmit={check}>
    <h3>{works ? 'Replace the key' : 'New key'}</h3>
    <KeyNeed {item} />
    <KeyField label={`New ${item.name} ${word}`} {word} bind:value={keys[first]} focus {busy} change={() => { stop = null; }} error={errorAt(first)}
      hint={`Kept in ${words.store} once ${item.name} accepts it.${works ? ' The old key works until then.' : ''}`} />
    {#if second}
      <div class="second">
        <KeyField label={second.name} word={second.word} optional bind:value={keys[second.slot]} {busy} change={() => { stop = null; }} error={errorAt(second.slot)}
          hint={hasSecond ? 'Leave it empty to keep the one you have.' : secondHint(second)} />
        <TextLink variant="accent" href={second.url} icon={ArrowSquareOutIcon}>Make the {second.word} at {second.from}</TextLink>
      </div>
    {/if}
    {#if scopeField}<TextField name="scope" label={scopeField.label} required mono readonly={busy} bind:value={scope} oninput={() => { stop = null; }} hint={keyNeed(item.id).idHint} error={stop?.fail === 'id' ? text : scope && !validScope ? 'Check the ID.' : ''} />{/if}
    {#if busy}<KeyNote text={`Asking ${item.name}…`} />{:else if stop && !atField}<KeyNote fail={stop.fail} {text} />{/if}
    <span class="act">
      <Button size="sm" aria-disabled={busy} onclick={() => { if (!busy) done(); }}>Cancel</Button>
      <Button size="sm" variant="primary" type="submit" disabled={!ready} aria-disabled={busy}>{busy ? 'Checking…' : stop && !atField ? 'Try again' : 'Check and save'}</Button>
    </span>
  </form>
{/if}

<style>
  h3 { font-size: var(--ui-font-size-md); font-weight: var(--ui-font-weight-medium); }
  p { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); text-wrap: pretty; }
  strong { font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-primary); }
  .failed { color: var(--ui-color-danger-text); }
  .ask { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-3) var(--ui-space-5); padding: var(--ui-space-3) var(--ui-space-4); border: 1px solid color-mix(in srgb, var(--ui-color-danger-solid) 45%, var(--ui-color-border-default)); border-radius: var(--ui-radius-panel); background: color-mix(in srgb, var(--ui-color-danger-solid) 8%, var(--ui-color-surface-canvas)); }
  .ask p { flex: 1 1 100%; }
  .ask span, .act { display: flex; gap: var(--ui-space-2); }
  .paste { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-3); padding: var(--ui-space-4); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); }
  .act { justify-content: flex-end; }
  .second { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: start; gap: var(--ui-space-1); font-size: var(--ui-font-size-sm); }
  .second > :global(:first-child) { width: 100%; }
</style>
