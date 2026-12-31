<script lang="ts">
  import { ago, stale, aged, nextTry, problemText, readAt, readTitle, stamp, STATE, stateText, type Account } from './model.js';
  let { account, quiet = false, next = true, times = true, why = false }: { account: Account; /** Adds the reason in a few words. */ why?: boolean; quiet?: boolean; times?: boolean; next?: boolean } = $props();
  const state = $derived(STATE[account.state]);
</script>

{#if account.state === 'ok'}<span class="read" class:stale={stale(account)} data-ui-tip={readTitle(account)}>{#if !quiet}{stamp(readAt(account))}{/if}</span>
{:else}<span class="wrap" data-ui-tip={problemText(account)}><span class={`state t-${state.tone}`} class:why={why && !!account.why}><i aria-hidden="true"></i><span>{stateText(account)}{why && account.why ? `: ${account.why}` : ''}</span></span>{#if times && aged(account)}<small>Values from {ago(account.readMinAgo).toLowerCase()}</small>{:else if times && account.readMinAgo !== null && !account.nextReadAt}<small class:stale={stale(account)} data-ui-tip={readTitle(account)}>Read {stamp(readAt(account))}</small>{/if}{#if next && account.nextReadAt}<small>{nextTry(account)}</small>{/if}</span>{/if}

<style>
  .read, small { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); white-space: nowrap; }
  .stale { color: var(--ui-usage-warn-text); } small { white-space: normal; } .wrap { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0 .5rem; }
  .state { display: inline-flex; align-items: center; gap: .375rem; font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-medium); color: var(--tone-text); white-space: normal; }
  .why { white-space: normal; align-items: baseline; } i { flex: none; width: .4375rem; height: .4375rem; border-radius: 50%; background: var(--tone); }
</style>
