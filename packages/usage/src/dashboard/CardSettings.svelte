<!-- How cards show limits: bars, used or left, how wide an account is, trend charts, and credits. For all kinds of service or for one; `kind` fixes it to one, as on that kind's own page. Appearance and the filter row share it. -->
<script lang="ts">
  import SegmentedControl from '@subset.dev/ui/components/SegmentedControl.svelte'; import Select from '@subset.dev/ui/components/Select.svelte'; import Switch from '@subset.dev/ui/components/Switch.svelte'; import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import { CATEGORIES, provider, type Category } from './model.js'; import type { CardLook } from './bars.js'; import { TILE_SIZES } from './tiles.js'; import BarPicker from './BarPicker.svelte'; import type { UsageStore } from './store.svelte.js';
  let { store, kind: fixed = null, tight = false }: { store: UsageStore; kind?: Category | null; /** Closer together, for a small panel. */ tight?: boolean } = $props();
  let scope = $state<Category | 'all'>('all'); const kind = $derived(fixed ?? (scope === 'all' ? null : scope)); const look = $derived(store.lookOf(kind)); const set = (change: Partial<CardLook>) => store.setLook(kind, change);
  const kinds = $derived(CATEGORIES.filter((item) => store.visible.some((account) => provider(account.provider).category === item.id)));
  const own = $derived(kinds.filter((item) => store.kinds[item.id]).map((item) => item.name));
</script>

<div class={['cards', { tight }]}>
  <div class="scope">{#if fixed}<h3>Cards for {CATEGORIES.find((item) => item.id === fixed)?.name}</h3>{:else}<div class="line"><h3>Cards for</h3><Select label="Cards for" hideLabel options={[{ value: 'all', label: 'All kinds' }, ...kinds.map((item) => ({ value: item.id, label: item.name }))]} bind:value={scope} /></div>{/if}
    <p aria-live="polite">{#if kind && store.kinds[kind]}This kind has its own settings. <TextLink variant="accent" onclick={() => set(store.lookOf(null))}>Use the same as all kinds</TextLink>{:else if kind}Same as all kinds until you change something here.{:else if own.length}Own settings: {own.join(', ')}. A change here replaces them.{:else}Choose one kind to give it its own settings.{/if}</p></div>
  <div class="stack"><h3>Usage bars</h3><BarPicker bind:value={() => look.bars, (bars) => set({ bars })} percent={look.percent} /></div>
  <div class="line"><h3>Limits show</h3><SegmentedControl label="Limits show" hideLabel options={[{ value: 'used', label: 'Used' }, { value: 'left', label: 'Left' }]} value={look.percent} onchange={(percent) => set({ percent })} /></div>
  <div class="under"><div class="line"><h3>Tile size</h3><SegmentedControl label="Tile size" hideLabel options={[...TILE_SIZES]} value={look.tileSize} onchange={(tileSize) => set({ tileSize })} /></div>
    <p>How many accounts fit side by side. On Home, Small is the same as Medium.</p></div>
  <div class="line"><div><h3>Trend charts</h3><p>{kind === 'coding' ? 'The last 48 hours of each limit.' : kind ? 'The last eight days of balances and spend.' : 'The last 48 hours of each limit, and the last eight days of balances and spend.'}</p></div><Switch label="Trend charts" bind:checked={() => look.trends, (trends) => set({ trends })} /></div>
  {#if !kind || kind === 'coding'}<div class="line"><div><h3>Credits and extra usage</h3><p>On AI coding passes that also have limits.</p></div><Switch label="Credits and extra usage" bind:checked={store.money} /></div>{/if}
</div>

<style>
  .cards { display: grid; gap: var(--ui-space-6); } .tight { gap: var(--ui-space-4); } .line { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-4); } .stack { display: grid; gap: var(--ui-space-3); }
  .under { display: grid; gap: var(--ui-space-2); } .scope { display: grid; gap: var(--ui-space-2); padding-top: var(--ui-space-6); border-top: 1px solid var(--ui-color-border-default); } .tight .scope { padding-top: var(--ui-space-4); }
  h3 { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); } p { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
</style>
