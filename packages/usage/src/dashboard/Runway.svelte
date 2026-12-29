<!-- Which credits end first, on a four-week axis: owed, known dates, and the days-left estimate where a provider has one. -->
<script lang="ts">
  import Button from '@subset.dev/ui/components/Button.svelte'; import ListButton from '@subset.dev/ui/components/ListButton.svelte';
  import Balances from './Balances.svelte'; import Mark from './Mark.svelte'; import { eventsFor, nameOf, provider } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { store, compact = false, title = 'Credits running out first', full = false }: { store: UsageStore; compact?: boolean; title?: string; /** Every credit, without a limit. */ full?: boolean } = $props();
  let more = $state(false); const all = $derived(full || more); const events = $derived(eventsFor(store.visible, 28).filter((event) => event.kind !== 'quota')); const rows = $derived(events.slice(0, all ? Infinity : compact ? 4 : 7));
</script>

<section class="runway" aria-label={title}><h2>{title}</h2>
  <div class="scale" aria-hidden="true"><span></span><div><i>Today</i><i style="left:25%">1 week</i><i style="left:50%">2 weeks</i><i style="left:100%">4 weeks</i></div><span></span></div>
  <ul>{#each rows as event (event.key)}<li><ListButton onclick={() => store.open(event.account.id)}>
    <span class="who"><Mark id={event.account.provider} size={16} /><span>{provider(event.account.provider).name} <em>{nameOf(event.account)}</em></span></span>
    <span class="track"><i class={`t-${event.tone}`} class:estimate={event.estimate} style={`width:${Math.max(1.5, event.days / 28 * 100)}%`}></i></span>
    <span class="what"><b>{event.text}</b><small>{#if event.kind === 'owed' && event.credit}{event.credit.label} · {/if}{event.detail}</small></span></ListButton></li>{:else}<li class="none">No credits run out in the next four weeks.</li>{/each}</ul>
  <Balances accounts={store.visible} horizon={28} limit={full ? Infinity : compact ? 4 : 6} open={(id) => store.open(id)} />
  {#if !full && (events.length > rows.length || more)}<Button size="sm" variant="ghost" onclick={() => { more = !more; }}>{more ? 'Show fewer' : `Show all ${events.length}`}</Button>{/if}</section>

<style>
  .runway { display: grid; gap: var(--ui-space-3); align-content: start; min-width: 0; } h2 { font-size: var(--ui-font-size-md); } em { font-style: normal; color: var(--ui-color-text-muted); } small { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  .runway > :global(button) { justify-self: start; margin-left: calc(var(--ui-space-2) * -1); }
  .runway li > :global(button), .scale { display: grid; grid-template-columns: 12rem minmax(4rem, 1fr) 15rem; gap: var(--ui-space-3); padding: .3125rem var(--ui-space-2); } .runway li > :global(button) { margin: 0 calc(var(--ui-space-2) * -1); width: calc(100% + var(--ui-space-4)); } .scale { padding: 0; }
  .scale div { position: relative; height: 1rem; } .scale i { position: absolute; font-style: normal; font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); transform: translateX(-50%); white-space: nowrap; } .scale i:first-child { transform: none; } .scale i:last-child { transform: translateX(-100%); }
  .who { display: flex; align-items: center; gap: var(--ui-space-2); min-width: 0; font-size: var(--ui-font-size-sm); } .who > span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .track { height: .625rem; border-radius: 3px; background: linear-gradient(90deg, var(--ui-usage-off) 1px, transparent 1px) 0 0 / 25% 100%, var(--ui-color-surface-sunken); } .track i { display: block; height: 100%; border-radius: 3px; background: var(--tone); } .track .estimate { background: repeating-linear-gradient(115deg, var(--tone) 0 4px, color-mix(in srgb, var(--tone) 62%, transparent) 4px 7px); }
  .what { display: grid; } .what b { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); } .none { color: var(--ui-color-text-muted); }
  @container (max-width: 900px) { .scale i:nth-child(2) { display: none; } }
  @container (max-width: 640px) { .scale { display: block; } .scale span { display: none; } .runway li > :global(button) { grid-template-columns: minmax(0, 1fr); gap: .3125rem; padding: var(--ui-space-2); } }
</style>
