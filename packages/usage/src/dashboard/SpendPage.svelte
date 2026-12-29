<!-- What was spent: the total by kind, then each account inside its kind, then what the total leaves out and why. -->
<script lang="ts">
  import ListButton from '@subset.dev/ui/components/ListButton.svelte';
  import Mark from './Mark.svelte'; import SpendBar from './SpendBar.svelte'; import { aged, hiddenText, nameOf, provider, spendText, stamp, STATE, totals, uncounted, usd, type Account } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
  const sum = $derived(totals(store.visible));
  const counted = $derived(store.visible.flatMap((account) => account.sameAsId ? [] :
    (account.spends ?? []).filter((spend) => spend.periodStart && spend.periodEnd).map((spend) => ({ account, spend })))
    .sort((a, b) => b.spend.amount - a.spend.amount));
  const out = $derived(store.visible.flatMap((account) => {
    const why = uncounted(account);
    if (why) return [{ account, why }];
    return (account.spends ?? []).filter((spend) => !spend.periodStart || !spend.periodEnd)
      .map((spend) => ({ account, why: `${spend.label} · No period given` }));
  }));
  const kinds = $derived(sum.categories.map((item) => ({ ...item, accounts: counted.filter(({ account }) => provider(account.provider).category === item.id) }))
    .filter((item) => item.accounts.length).sort((a, b) => b.spend - a.spend));
  const part = (value: number) => { if (!sum.spend) return '—'; const share = value / sum.spend * 100; return value > 0 && share < 1 ? 'under 1%' : `${Math.round(share)}%`; };
</script>

{#snippet who(account: Account)}<Mark id={account.provider} size={16} /><span class="who">{provider(account.provider).name} <em>{nameOf(account)}</em></span>{/snippet}

<section class="card sum"><div><p class="big">{sum.readers ? usd(sum.spend) : 'Not reported'}</p>{#if store.hiddenOnes}<p class="fine">{hiddenText(store.hiddenOnes)}</p>{/if}<p class="fine">{sum.readers === 1 ? '1 account' : `${sum.readers} accounts, each in its own billing period`}. Subscription fees aren’t included.</p></div><SpendBar totals={sum} legend={false} height={12} /><ul class="legend">{#each kinds as kind (kind.id)}<li><i style={`background:var(--ui-usage-${kind.id})`}></i>{kind.name}<b>{part(kind.spend)}</b></li>{/each}</ul></section>
{#if kinds.length}<section class="card table"><div class="head" aria-hidden="true"><span></span><span>Account</span><span>Period</span><span>Share of the total</span><span></span><span class="num">Amount</span></div>{#each kinds as kind (kind.id)}<h2><i style={`background:var(--ui-usage-${kind.id})`}></i>{kind.name}<b>{usd(kind.spend)}</b></h2>
  <ul>{#each kind.accounts as { account, spend } (JSON.stringify([account.id, spend.id]))}<li><ListButton onclick={() => store.open(account.id)}>{@render who(account)}<span class="period">{spend.label} · {spendText(spend)}{#if account.state !== 'ok'} · {STATE[account.state].label}{/if}{#if spend.asOf && (aged(account) || spend.asOf !== account.observedAt)} · Values from {stamp(Date.parse(spend.asOf))}{/if}</span><span class="bar" aria-hidden="true"><i style={`width:${spend.amount ? Math.max(1, spend.amount / sum.spend * 100) : 0}%;background:var(--ui-usage-${kind.id})`}></i></span><span class="part">{part(spend.amount)}</span><b>{usd(spend.amount)}</b></ListButton></li>{/each}</ul>{/each}<p class="total">Total<b>{usd(sum.spend)}</b></p></section>{/if}
{#if out.length}<section class="card"><h2 class="out">Not in the total</h2><ul>{#each out as { account, why }, index (index)}<li><ListButton onclick={() => store.open(account.id)}>{@render who(account)}<span class="why">{why}</span></ListButton></li>{/each}</ul></section>{/if}

<style>
  .card { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-1); padding: var(--ui-space-4) var(--ui-space-5); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); } .sum { gap: var(--ui-space-4); padding-block: var(--ui-space-5); } .big { font-size: 2.25rem; font-weight: var(--ui-font-weight-bold); line-height: 1.1; letter-spacing: -.025em; } .fine { margin-top: var(--ui-space-1); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); }
  h2 { display: flex; align-items: center; gap: var(--ui-space-2); padding-bottom: var(--ui-space-1); font-size: var(--ui-font-size-md); } h2 i { width: .5rem; height: .5rem; border-radius: 2px; } h2 b { margin-left: auto; } ul:not(.legend) + h2 { margin-top: var(--ui-space-3); padding-top: var(--ui-space-4); border-top: 1px solid var(--ui-color-border-default); }
  .legend { display: flex; flex-wrap: wrap; gap: var(--ui-space-1) var(--ui-space-6); margin: 0; font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); } .legend li { display: flex; align-items: center; gap: var(--ui-space-2); } .legend i { width: .5rem; height: .5rem; border-radius: 2px; } .legend b { color: var(--ui-color-text-primary); }
  .head { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); padding-bottom: var(--ui-space-2); margin-bottom: var(--ui-space-2); border-bottom: 1px solid var(--ui-color-border-default); } .num, .part { text-align: right; } .part { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } .total { display: flex; justify-content: space-between; margin-top: var(--ui-space-2); padding-top: var(--ui-space-3); border-top: 1px solid var(--ui-color-border-default); font-weight: var(--ui-font-weight-bold); }
  ul { margin: 0 calc(var(--ui-space-2) * -1); } .head, .card li > :global(button) { display: grid; grid-template-columns: 1rem minmax(0, 1fr) 14rem minmax(4rem, 11rem) 3.5rem 5rem; gap: var(--ui-space-3); font-size: var(--ui-font-size-sm); } em { font-style: normal; color: var(--ui-color-text-muted); } li b { text-align: right; font-weight: var(--ui-font-weight-medium); } .period, .why { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } .why { grid-column: 3 / -1; } .head { font-size: var(--ui-font-size-xs); }
  .bar { height: .3125rem; border-radius: 99px; background: var(--ui-color-surface-sunken); overflow: hidden; } .bar i { display: block; height: 100%; border-radius: inherit; }
  @container (max-width: 760px) { .head { display: none; } .part { grid-row: 2; grid-column: 3; } .card li > :global(button) { grid-template-columns: 1rem minmax(0, 1fr) auto; gap: .125rem var(--ui-space-2); } .period, .why { grid-row: 2; grid-column: 2 / -1; } .period { grid-column: 2; } .bar { display: none; } }
</style>
