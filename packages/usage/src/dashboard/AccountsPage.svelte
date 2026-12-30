<!-- Every account in one table: how Subset reads it, its state, and when it was last read. Search and one filter sit in the table's own top row. -->
<script lang="ts">
  import { tick } from 'svelte';
  import EyeIcon from 'phosphor-svelte/lib/EyeIcon';
  import EyeSlashIcon from 'phosphor-svelte/lib/EyeSlashIcon';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import CaretRightIcon from 'phosphor-svelte/lib/CaretRightIcon';
  import Chip from '@subset.dev/ui/components/Chip.svelte'; import Icon from '@subset.dev/ui/components/Icon.svelte'; import ListButton from '@subset.dev/ui/components/ListButton.svelte'; import TextField from '@subset.dev/ui/components/TextField.svelte';
  import Mark from './Mark.svelte'; import Text from '@subset.dev/ui/components/InlineCode.svelte'; import { ago, stale, bySeverity, nameOf, needsLook, nextTry, provider, sourceText, STATE, type Account } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { store, look = $bindable(false) }: { store: UsageStore; /** Only the accounts that need a look, worst first. */ look?: boolean } = $props();
  let query = $state('');
  let filteringHidden = $state(false);
  let table = $state<HTMLElement>();
  $effect(() => { if (!store.hiddenOnes.length) filteringHidden = false; });
  const onlyHidden = $derived(filteringHidden && store.hiddenOnes.length > 0);
  const active = $derived(store.managedAccounts.filter((account) => !account.hidden));
  const attention = $derived(active.filter(needsLook).sort(bySeverity));
  const shown = $derived((look ? attention : onlyHidden ? store.hiddenOnes : [...active, ...store.hiddenOnes])
    .filter((account) => `${provider(account.provider).name} ${nameOf(account)} ${sourceText(account)}`.toLowerCase().includes(query.trim().toLowerCase())));
  const label = (account: Account) => account.state === 'newer' ? nameOf(account) : `${provider(account.provider).name} ${nameOf(account)}`;
  async function show(account: Account) {
    if (!await store.show([account.id])) return;
    await tick();
    const row = table?.querySelector<HTMLElement>(`[data-account="${CSS.escape(account.id)}"] .ui-list-button`);
    (row ?? table?.querySelector<HTMLElement>('input'))?.focus();
  }
  const read = (account: Account) => account.source.method === 'env' && account.credentials ? `Variable \`${account.source.value}\`` : sourceText(account);
</script>

<section class="table" aria-label="Accounts" bind:this={table}>
  <div class="tools">
    <TextField label="Find an account" hideLabel placeholder="Find an account" bind:value={query} />
    <div class="chips" role="toolbar" aria-label="Show">
      <Chip pressed={!look && !onlyHidden} meta={String(store.managedAccounts.length)} onclick={() => { look = filteringHidden = false; }}>All</Chip>
      <Chip pressed={look} meta={String(attention.length)} onclick={() => { look = true; filteringHidden = false; }}>Needs a look</Chip>
      {#if store.hiddenOnes.length}<Chip pressed={onlyHidden} meta={String(store.hiddenOnes.length)} onclick={() => { look = false; filteringHidden = true; }}>Hidden</Chip>{/if}
    </div>
  </div>
  <div class="head" aria-hidden="true"><span></span><span>Account</span><span>Read with</span><span>Status</span><span>Last read</span><span></span></div>
  <ul>
    {#each shown as account (account.id)}
      {@const state = STATE[account.state === 'ok' && stale(account) ? 'older' : account.state]}
      <li class:away={account.hidden} data-account={account.id}>
        <ListButton aria-label={account.hidden ? `Open ${label(account)}` : undefined} onclick={() => store.open(account.id)}>
          {#if account.state === 'newer'}
            <span></span><span class="name">{nameOf(account)}</span><span class="src"></span>
          {:else}
            <Mark id={account.provider} size={18} />
            <span class="name">{provider(account.provider).name} <em>{nameOf(account)}</em>{#if account.sameAs}<small>Same account as {account.sameAs}</small>{/if}</span>
            <span class="src"><Text text={read(account)} /></span>
          {/if}
          {#if account.hidden}
            <span class="state ok"><Icon icon={EyeSlashIcon} size={14} />Hidden</span>
          {:else}
            <span class={`state t-${state.tone}`} class:ok={account.state === 'ok' && !stale(account)}>
              <i></i><span><span>{state.label}</span>{#if account.nextReadAt}<small>{nextTry(account)}</small>{/if}</span></span>
            {#if account.state !== 'newer'}<span class="last" class:stale={stale(account)}>{ago(account.readMinAgo)}</span><Icon icon={CaretRightIcon} size={14} />{/if}
          {/if}
        </ListButton>
        {#if account.hidden}
          <Button size="sm" class="show" icon={EyeIcon} aria-label={`Show ${label(account)}`} aria-disabled={store.actionBusy} onclick={() => show(account)}>Show</Button>
        {/if}
      </li>
    {:else}
      <li class="none">{query ? `No account matches “${query}”.` : 'Every account was read.'}</li>
    {/each}
  </ul>
</section>

<style>
  .table { border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); overflow: hidden; } .tools { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-3); padding: var(--ui-space-3) var(--ui-space-4); } .tools > :global(.ui-field) { flex: 0 1 20rem; } .chips { display: flex; flex-wrap: wrap; gap: var(--ui-space-2); }
  .head, .table li > :global(.ui-list-button) { display: grid; grid-template-columns: 1.125rem minmax(0, 1.3fr) minmax(0, 1.2fr) minmax(0, .9fr) 6rem .875rem; align-items: center; gap: var(--ui-space-3); padding: var(--ui-space-2) var(--ui-space-4); } .head { border-block: 1px solid var(--ui-color-border-default); font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  .table li > :global(.ui-list-button) { min-height: calc(1rem + 1.75rem * var(--n-d)); border-radius: 0; font-size: var(--ui-font-size-sm); } li + li { border-top: 1px solid var(--ui-color-border-subtle); } .none { padding: var(--ui-space-4); color: var(--ui-color-text-muted); }
  .name { min-width: 0; font-weight: var(--ui-font-weight-medium); } em { font-style: normal; font-weight: var(--ui-font-weight-regular); color: var(--ui-color-text-muted); } small { display: block; font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-regular); color: var(--ui-color-text-muted); } .src { overflow: hidden; text-overflow: ellipsis; } .src, .last { min-width: 0; color: var(--ui-color-text-muted); } .last { font-size: var(--ui-font-size-xs); }
  .last.stale { color: var(--ui-usage-warn-text); } .state { display: flex; gap: .5rem; min-width: 0; color: var(--tone-text); font-weight: var(--ui-font-weight-medium); } .state i { flex: none; width: .4375rem; height: .4375rem; margin-top: .4375rem; border-radius: 50%; background: var(--tone); } .ok { color: var(--ui-color-text-secondary); font-weight: var(--ui-font-weight-regular); }
  .away { position: relative; } .away > :global(.show) { position: absolute; right: var(--ui-space-4); top: 50%; translate: 0 -50%; } .away .name { font-weight: var(--ui-font-weight-regular); color: var(--ui-color-text-secondary); } .away :global(.mark) { opacity: .6; } .away .state { align-items: center; }
  @container (max-width: 760px) { .head { display: none; } .tools { flex-wrap: wrap; border-bottom: 1px solid var(--ui-color-border-default); } .tools > :global(.ui-field) { flex: 1 1 100%; } .table li > :global(.ui-list-button) { grid-template-columns: 1.125rem minmax(0, 1fr) auto; gap: .125rem var(--ui-space-3); } .table li > :global(.ui-list-button > svg:last-child) { display: none; } .src { grid-row: 2; grid-column: 2; font-size: var(--ui-font-size-xs); } .last { grid-row: 2; grid-column: 3; text-align: right; } .state { max-width: 8rem; } .away .src { display: none; } .away .state { grid-row: 2; grid-column: 2; font-size: var(--ui-font-size-xs); } .away .name { padding-inline-end: 5rem; overflow-wrap: anywhere; } }
</style>
