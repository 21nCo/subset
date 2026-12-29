<script lang="ts">
  import { tick } from 'svelte';
  import EyeIcon from 'phosphor-svelte/lib/EyeIcon';
  import EyeSlashIcon from 'phosphor-svelte/lib/EyeSlashIcon';
  import PushPinIcon from 'phosphor-svelte/lib/PushPinIcon';
  import PushPinSlashIcon from 'phosphor-svelte/lib/PushPinSlashIcon';
  import TrashIcon from 'phosphor-svelte/lib/TrashIcon';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import Dialog from '@subset.dev/ui/components/Dialog.svelte';
  import IconButton from '@subset.dev/ui/components/IconButton.svelte';
  import Detail from './Detail.svelte';
  import { focusPageHeading } from './focus.js';
  import { nameOf, provider, removalDetail, type Account } from './model.js';
  import type { UsageStore } from './store.svelte.js';

  let { account, store, agent, phone }: { account: Account; store: UsageStore; agent: boolean; phone: boolean } = $props();
  const opener = typeof document !== 'undefined' ? document.activeElement : null;
  const editable = $derived(!agent && !store.readonly && !!account.profile && account.state !== 'newer');
  let asking = $state(false);
  let confirmation = $state<HTMLElement>();
  let removeTrigger: HTMLElement | undefined;
  let error = $state('');
  const setError = (text: string) => { error = text; };

  async function close(focusUndo = false) {
    store.detailId = null;
    await tick();
    const undo = focusUndo && document.querySelector<HTMLElement>('.usage-undo');
    if (undo) undo.focus();
    else if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus();
    else focusPageHeading();
  }

  async function toggleHidden() {
    if (!editable || store.actionBusy) return;
    error = '';
    if (account.hidden) await store.show([account.id], setError);
    else if (await store.hide(account.id, setError)) {
      if (store.detailId === account.id) await close(true);
    }
  }
  async function confirm(event: MouseEvent) {
    if (store.actionBusy) return;
    removeTrigger = event.currentTarget as HTMLElement;
    error = '';
    asking = true;
    await tick();
    confirmation?.querySelector('button')?.focus();
  }
  async function keep() {
    asking = false;
    error = '';
    await tick();
    removeTrigger?.focus();
  }
  async function remove() {
    error = '';
    if (await store.remove(account.id, setError)) await close();
  }
</script>

{#snippet actions()}
  {@const pin = account.pinned ? 'Unpin' : 'Pin'}
  {@const pinIcon = account.pinned ? PushPinSlashIcon : PushPinIcon}
  {@const visibility = account.hidden ? 'Show' : 'Hide'}
  {@const visibilityIcon = account.hidden ? EyeIcon : EyeSlashIcon}
  {#if phone}
    <IconButton size="sm" icon={pinIcon} label={pin} aria-disabled={store.actionBusy} onclick={() => store.pin(account.id, setError)} />
    <IconButton size="sm" icon={visibilityIcon} label={visibility} aria-disabled={store.actionBusy} onclick={toggleHidden} />
    <IconButton size="sm" variant="danger" icon={TrashIcon} label="Remove" aria-expanded={asking} aria-disabled={store.actionBusy} onclick={confirm} />
  {:else}
    <Button size="sm" icon={pinIcon} aria-disabled={store.actionBusy} onclick={() => store.pin(account.id, setError)}>{pin}</Button>
    <Button size="sm" icon={visibilityIcon} aria-disabled={store.actionBusy} onclick={toggleHidden}>{visibility}</Button>
    <Button size="sm" variant="danger" icon={TrashIcon} aria-expanded={asking} aria-disabled={store.actionBusy} onclick={confirm}>Remove</Button>
  {/if}
{/snippet}

<Dialog title="Account" width="34rem" open onclose={() => close()} actions={editable ? actions : undefined}>
  <div class="in">
    {#if asking && editable && account.profile}
      <div class="ask" role="group" aria-label="Remove this account" bind:this={confirmation}>
        <p><strong>Remove {provider(account.provider).name} · {nameOf(account)}?</strong> Subset forgets this account and its history. {removalDetail(account.profile)}</p>
        <span><Button size="sm" onclick={keep}>Keep</Button><Button size="sm" variant="danger" aria-disabled={store.actionBusy} onclick={remove}>Remove account</Button></span>
      </div>
    {/if}
    {#if error}<p class="t-bad error" role="alert">{error}</p>{/if}
    {#if account.hidden}<p class="away">Hidden everywhere but on the Accounts page, and not counted in totals. Subset still reads it.</p>{/if}
    <Detail {account} {store} readonly={agent || store.readonly} onCollectorChange={() => { error = ''; }} />
  </div>
</Dialog>

<style>
  .in { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-4); }
  p { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); text-wrap: pretty; }
  strong, .error { color: var(--ui-color-danger-text); }
  strong { font-weight: var(--ui-font-weight-medium); }
  .ask { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-3) var(--ui-space-5); padding: var(--ui-space-3) var(--ui-space-4); border: 1px solid color-mix(in srgb, var(--ui-color-danger-solid) 45%, var(--ui-color-border-default)); border-radius: var(--ui-radius-panel); background: color-mix(in srgb, var(--ui-color-danger-solid) 8%, var(--ui-color-surface-canvas)); }
  .ask p { flex: 1 1 16rem; }
  .ask span { display: flex; gap: var(--ui-space-2); }
  .away { text-wrap: balance; padding: var(--ui-space-2) var(--ui-space-3); border-radius: var(--ui-radius-control); background: var(--ui-color-surface-sunken); }
</style>
