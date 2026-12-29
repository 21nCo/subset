<!-- When each of an account's quotas starts again, and its banked resets. Using one is asked twice, because it can't be taken back. -->
<script lang="ts">
  import Button from '@subset.dev/ui/components/Button.svelte'; import Dialog from '@subset.dev/ui/components/Dialog.svelte'; import Mark from './Mark.svelte'; import { compactDuration } from '../present.js'; import { clock, DAY, nameOf, paceOf, provider, type Account, type Quota, percentText } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { account, store, readonly = false }: { readonly?: boolean; account: Account; store: UsageStore } = $props();
  const look = $derived(store.lookOf(provider(account.provider).category)); let sure = $state(false); let busy = $state(false);
  const HOUR = DAY / 24; const when = (at: number) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at); const ends = (window: Quota) => window.resetsInH === null ? null : clock.now + window.resetsInH * HOUR;
  async function use() { busy = true; if (await store.useReset(account.id)) sure = false; busy = false; }
</script>

<Dialog title={`Resets · ${nameOf(account)}`} width="35rem" open onclose={() => { store.resetsId = null; store.resetsFor = ''; }}>{#snippet lead()}<Mark id={account.provider} size={30} tile />{/snippet}
  <div class="all">{#each account.quota ?? [] as window (window.label)}{@const end = ends(window)}{@const pace = paceOf(window, look.percent)}<section class:focus={store.resetsFor === window.label}><h3>{window.label}</h3><dl>
      <div><dt>Resets</dt><dd>{end === null ? 'Not reported' : `${when(end)} · in ${compactDuration(end - clock.now)}`}</dd></div><div><dt>Window started</dt><dd>{end === null || !window.hours ? 'Unavailable' : when(end - window.hours * HOUR)}</dd></div>
      <div><dt>Usage</dt><dd>{percentText(window.used)} used · {percentText(100 - window.used)} left</dd></div><div><dt>At this pace</dt><dd>{window.used >= 100 ? 'Limit reached' : pace?.text ?? 'Not enough of the window has passed to estimate'}</dd></div></dl></section>{/each}
    {#if account.banked}<section><h3>Banked resets</h3><dl><div><dt>Available</dt><dd>{account.banked}</dd></div><div><dt>Earliest expiry</dt><dd>{account.bankedUntil ?? 'Not reported'}</dd></div></dl>{#if account.bankedList?.length}<ul>{#each account.bankedList as item, index (index)}<li><span>{item.name}{#if !index}<em>Used next</em>{/if}</span><small>{[item.granted && `Granted ${item.granted}`, item.expires ? `expires ${item.expires}` : 'no expiry'].filter(Boolean).join(', ')}</small></li>{/each}</ul>{/if}
      <div class="use"><p>{sure ? 'Every quota of this account goes back to 0% used right away. This can’t be undone.' : 'A banked reset clears the current usage windows right away.'}{#if !sure && account.bankedList?.length}{' '}Uses <strong>{account.bankedList[0].name}</strong>{account.bankedList[0].expires ? `, which expires ${account.bankedList[0].expires}` : ''}.{/if}</p>{#if !readonly && !store.readonly}{#if sure}<Button size="sm" onclick={() => { sure = false; }}>Keep</Button><Button size="sm" variant="primary" disabled={busy} onclick={use}>{busy ? 'Resetting…' : 'Use 1 reset now'}</Button>{:else}<Button size="sm" onclick={() => { sure = true; }}>Use a reset…</Button>{/if}{/if}</div></section>{/if}
    <p>Window start and pace are estimates from the reported reset time and window length.</p></div></Dialog>

<style>
  .all { display: grid; gap: var(--ui-space-3); } section { border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); overflow: hidden; } h3 { padding: var(--ui-space-2) var(--ui-space-3); font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); background: var(--ui-color-surface-sunken); }
  .focus { border-color: var(--ui-color-accent-solid); box-shadow: 0 0 0 1px var(--ui-color-accent-solid); }
  dl { display: grid; grid-template-columns: 1fr 1fr; } dl div { padding: var(--ui-space-2) var(--ui-space-3); border-top: 1px solid var(--ui-color-border-subtle); min-width: 0; } dt, small, p { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } dd, li { font-size: var(--ui-font-size-sm); }
  li { display: grid; padding: var(--ui-space-2) var(--ui-space-3); border-top: 1px solid var(--ui-color-border-subtle); } em { margin-left: var(--ui-space-2); font-style: normal; font-size: var(--ui-font-size-xs); color: var(--ui-color-accent-text); } .use { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-2); padding: var(--ui-space-2) var(--ui-space-3); border-top: 1px solid var(--ui-color-border-subtle); } .use p { flex: 1 1 14rem; }
  @container (max-width: 640px) { dl { grid-template-columns: 1fr; } }
</style>
