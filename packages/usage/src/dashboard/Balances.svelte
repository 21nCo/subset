<!-- The balances outside the "running out first" ranking: those that end later, and those with no known end. A provider that gains an estimate or a date moves up by itself. -->
<script lang="ts">
  import Button from '@subset.dev/ui/components/Button.svelte'; import ListButton from '@subset.dev/ui/components/ListButton.svelte';
  import Mark from './Mark.svelte'; import { balance, endsLater, nameOf, provider, undated, type Account } from './model.js';
  let { accounts, horizon, limit = 6, open }: { accounts: Account[]; horizon: number; limit?: number; open: (id: string) => void } = $props();
  let all = $state(false);
  const later = $derived(endsLater(accounts, horizon));
  const none = $derived(undated(accounts).flatMap((account) => account.credits.map((credit) => ({ account, credit, named: account.credits.length > 1 })))); const shown = $derived(all ? none : none.slice(0, limit));
</script>

{#snippet item(account: Account, text: string)}<li><ListButton onclick={() => open(account.id)}><Mark id={account.provider} size={14} /><span>{provider(account.provider).name} <em>{nameOf(account)}</em></span><b>{text}</b></ListButton></li>{/snippet}

{#if later.length || none.length}<div class="balances">
  {#if later.length}<h3>Ends later</h3><ul>{#each later as event (event.key)}{@render item(event.account, event.estimate ? `${event.text}, estimate` : `${balance(event.credit!)}, ${event.text.replace(/^./, (first) => first.toLowerCase())}`)}{/each}</ul>{/if}
  {#if none.length}<h3>No known end</h3><ul>{#each shown as { account, credit, named } (JSON.stringify([account.id, credit.id ?? credit.label]))}{@render item(account, `${named ? `${credit.label} · ` : ''}${balance(credit)}`)}{/each}
    {#if none.length > limit}<li class="more"><Button size="sm" variant="ghost" onclick={() => { all = !all; }}>{all ? 'Show fewer' : `${none.length - limit} more`}</Button></li>{/if}</ul>{/if}
</div>{/if}

<style>
  .balances { display: grid; grid-template-columns: 6rem minmax(0, 1fr); gap: var(--ui-space-1) var(--ui-space-3); padding-top: var(--ui-space-3); border-top: 1px solid var(--ui-color-border-subtle); font-size: var(--ui-font-size-xs); }
  h3 { padding: .3125rem 0; font-size: inherit; font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-muted); }
  ul { display: flex; flex-wrap: wrap; gap: 0 var(--ui-space-2); min-width: 0; } li { min-width: 0; } .more > :global(button) { margin-left: -.3125rem; } li > :global(button) { width: auto; gap: .375rem; padding: .25rem .375rem; font-size: inherit; }
  em { font-style: normal; color: var(--ui-color-text-muted); } b { font-weight: var(--ui-font-weight-medium); }
  @container (max-width: 640px) { .balances { grid-template-columns: minmax(0, 1fr); } h3 { padding-bottom: 0; } ul { display: grid; } li > :global(button) { width: 100%; padding-inline: 0; } span { flex: 1; } }
</style>
