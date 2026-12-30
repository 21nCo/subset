<!-- Everything that can run out: credits by the day they end, then every budget and quota, fullest first. -->
<script lang="ts">
  import Button from '@subset.dev/ui/components/Button.svelte'; import LimitRows from './LimitRows.svelte'; import Runway from './Runway.svelte'; import Figures, { type Figure } from './Figures.svelte'; import { endsLater, eventsFor, limits, nameOf, provider, undated, type Account } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { store }: { store: UsageStore } = $props();
  const rows = $derived(limits(store.visible, store.percent)); const caps = $derived(rows.filter((row) => row.kind === 'cap')); const quotas = $derived(rows.filter((row) => row.kind === 'quota')); let all = $state(false);
  const ends = $derived(eventsFor(store.visible, 28).filter((event) => event.kind !== 'quota')); const owed = $derived(ends.filter((event) => event.kind === 'owed')); const soon = $derived(ends.filter((event) => event.kind !== 'owed')); const who = (account: Account) => `${provider(account.provider).name} ${nameOf(account)}`;
  const full = (list: typeof rows, label: string): Figure => { const near = list.filter((row) => row.used >= 85); const early = list.filter((row) => row.early && row.used < 85).length; const runs = `${early} ${near.length ? 'more ' : ''}${early === 1 ? 'runs' : 'run'} out before the reset`; return { label, value: String(near.length), note: near.length ? `Fullest: ${who(near[0].account)}${early ? `. ${runs}` : ''}` : early ? runs : 'All have room', tone: near.length ? 'bad' : undefined }; };
  const figures = $derived<Figure[]>([{ label: 'Below zero', value: String(owed.length), note: owed.length ? who(owed[0].account) : 'No balance is owed', tone: owed.length ? 'bad' : undefined }, { label: 'End in four weeks', value: String(soon.length), note: soon.length ? `Next: ${who(soon[0].account)}` : `${endsLater(store.visible, 28).length + undated(store.visible).reduce((n, account) => n + account.credits.length, 0)} end later or have no known end` }, full(caps, store.percent === 'left' ? 'Budgets with 15% or less' : 'Budgets over 85%'), full(quotas, store.percent === 'left' ? 'Quotas with 15% or less' : 'Quotas over 85%')]);
</script>

<Figures label="What runs out" items={figures} />
<div class="card"><Runway {store} title="Credits" full /></div>
<section class="card"><h2>Budgets</h2>{#if caps.length}<LimitRows percent={store.percent} rows={caps} notes last="At the limit" open={(id) => store.open(id)} />{:else}<p>No account has a budget Subset can read.</p>{/if}</section>
<section class="card"><h2>Quotas</h2>{#if quotas.length}<LimitRows percent={store.percent} rows={quotas.slice(0, all ? Infinity : 8)} notes last="Resets" open={(id) => store.open(id)} />{#if quotas.length > 8}<div><Button size="sm" variant="ghost" onclick={() => { all = !all; }}>{all ? 'Show fewer' : `Show all ${quotas.length}`}</Button></div>{/if}{:else}<p>No account has a quota.</p>{/if}</section>

<style>
  .card { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-2); padding: var(--ui-space-4) var(--ui-space-5); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); } h2 { font-size: var(--ui-font-size-md); } p { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); } .card div { margin-left: -.5rem; }
</style>
