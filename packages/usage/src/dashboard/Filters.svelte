<!-- The filter row: everything, the pinned accounts, then one provider each, on one line that scrolls sideways. The button at its end holds the order and what the cards show. -->
<script lang="ts">
  import PushPinIcon from 'phosphor-svelte/lib/PushPinIcon'; import SlidersHorizontalIcon from 'phosphor-svelte/lib/SlidersHorizontalIcon'; import Chip from '@subset.dev/ui/components/Chip.svelte'; import Icon from '@subset.dev/ui/components/Icon.svelte'; import Menu from '@subset.dev/ui/components/Menu.svelte'; import Select from '@subset.dev/ui/components/Select.svelte';
  import CardSettings from './CardSettings.svelte'; import Mark from './Mark.svelte'; import { ORDERS } from './order.js'; import type { Category, Group } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { groups, store, kind = null, only = $bindable(null) }: { groups: Group[]; store: UsageStore; /** The kind of service this row is about; null is all of them. */ kind?: Category | null; /** A provider's id, 'pinned', or null for all. */ only?: string | null } = $props();
  const count = $derived(groups.reduce((total, item) => total + item.accounts.length, 0)); const pinned = $derived(groups.reduce((total, item) => total + item.accounts.filter((account) => account.pinned).length, 0));
  let row = $state<HTMLElement>(); let before = $state(false); let after = $state(false); const edges = () => { if (!row) return; before = row.scrollLeft > 4; after = row.scrollLeft + row.clientWidth < row.scrollWidth - 4; }; $effect(() => { void groups; edges(); });
  $effect(() => {
    if (only === 'pinned' ? !pinned : only && !groups.some((entry) => entry.provider.id === only)) only = null;
  });
  const pick = (id: string | null) => (only = only === id ? null : id);
</script>

<svelte:window onresize={edges} />
<div class="filter"><div class="chips" class:before class:after role="toolbar" aria-label="Filter by provider" bind:this={row} onscroll={edges}><Chip pressed={!only} meta={String(count)} onclick={() => { only = null; }}>All</Chip>{#if pinned}<Chip pressed={only === 'pinned'} meta={String(pinned)} onclick={() => pick('pinned')}><span class="chip"><Icon icon={PushPinIcon} size={14} weight="fill" />Pinned</span></Chip>{/if}{#if groups.length > 1}{#each groups.filter((group) => group.provider.id !== 'unknown') as entry (entry.provider.id)}<Chip pressed={only === entry.provider.id} meta={String(entry.accounts.length)} onclick={() => pick(entry.provider.id)}><span class="chip"><Mark id={entry.provider.id} size={14} />{entry.provider.name}</span></Chip>{/each}{/if}</div>
  <Menu icon={SlidersHorizontalIcon} label="View options" form><div class="options"><div class="sort"><h3>Sort by</h3><Select label="Sort by" hideLabel options={ORDERS.map((order) => ({ value: order.id, label: order.name }))} bind:value={store.order} /></div><CardSettings {store} {kind} tight /></div></Menu></div>

<style>
  .filter { display: flex; align-items: center; gap: var(--ui-space-3); min-width: 0; } .chips { --l: 0rem; --r: 0rem; flex: 1; min-width: 0; display: flex; gap: var(--ui-space-2); padding: 3px; margin: -3px; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; mask-image: linear-gradient(to right, transparent, #000 var(--l), #000 calc(100% - var(--r)), transparent); } .chips:focus-within { mask-image: none; } .chips::-webkit-scrollbar { display: none; } .before { --l: 3rem; } .after { --r: 3rem; } .chips > :global(*) { flex: none; }
  .chip :global(.mark) { color: inherit !important; } .chip { display: inline-flex; align-items: center; gap: .375rem; white-space: nowrap; }
  .options { display: grid; gap: var(--ui-space-4); } .sort { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-4); } h3 { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); }
</style>
