<!-- A trend chart with its heading; `open` adds the button that shows it large. The chart's code loads only where one is shown. -->
<script lang="ts" module>
  let chart: Promise<typeof import('./TrendChart.svelte')> | undefined; const load = () => (chart ??= import('./TrendChart.svelte'));
</script>
<script lang="ts">
  import { dayText } from './graphs.js';
  import ArrowsOutSimpleIcon from 'phosphor-svelte/lib/ArrowsOutSimpleIcon'; import IconButton from '@subset.dev/ui/components/IconButton.svelte'; import type { Trend } from './trend.js';
  let { trend, name, height = 104, open, notes = false, showSpendName = false }: { trend: Trend; /** Says under the chart how its days were obtained. */ notes?: boolean; showSpendName?: boolean; name: string; height?: number; open?: () => void } = $props();
</script>

<div class="trend"><div class="top"><span>{#if showSpendName && trend.kind === 'bars'}{trend.series[0].name} · {/if}{trend.label}{#if trend.unit === 'credits' && !/credits/i.test(trend.label)}{' · '}credits{/if}</span>{#if open}<IconButton icon={ArrowsOutSimpleIcon} size="sm" variant="ghost" class="expand" label={`Expand trend chart of ${name}`} hint="Expand trend chart" onclick={open} />{/if}</div>
  <figure>
    <div class="room" style:min-height={`${height}px`}>
      {#await load() then { default: TrendChart }}<TrendChart {trend} {name} {height} />
      {:catch}<p>The chart could not be loaded.{#if trend.kind !== 'percent'}{' '}{trend.text}{/if}</p>{/await}
    </div>
    {#if trend.series.length > 1}<figcaption>{#each trend.series as item, index (index)}<span><i style={`background:var(--ui-usage-s${index + 1})`}></i>{item.name}</span>{/each}</figcaption>{/if}
    {#if notes}{#if trend.source}<p>{trend.source}</p>{/if}{#each trend.days ?? [] as day (day.date)}
      {#if day.amount !== null && day.fromDate}<p>{dayText(day)}</p>
      {:else if trend.kind === 'bars' && day.today && day.amount !== null}
        <p>{day.amount === 0 ? dayText(day) : 'The lighter bar is today so far.'}</p>
      {/if}
    {/each}{/if}
  </figure>
</div>

<style>
  figure { margin: 0; }
  /* Never a scroll area: its bars would take room from the chart. A long message makes the block higher. */ .room { overflow-x: clip; overflow-wrap: anywhere; }
  figcaption { display: flex; flex-wrap: wrap; gap: .25rem .75rem; margin-top: .25rem; font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  figcaption span { display: inline-flex; min-width: 0; overflow-wrap: anywhere; align-items: center; gap: .3125rem; }
  i { flex: none; width: 10px; height: 2px; border-radius: 1px; }

  /* Not a grid: Safari kept the heading at the height of its first, narrowest layout until the chart came. */ .trend { min-width: 0; } figure { margin-top: 2px; } .top { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-2); min-height: 1.25rem; font-size: .6875rem; letter-spacing: .06em; text-transform: uppercase; color: var(--ui-color-text-muted); } .top span { overflow-wrap: anywhere; } .top :global(button) { margin: -.375rem 0; } p { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  /* As today: the button shows on hover or keyboard focus, and always where there is no pointer to hover with. */ .trend :global(.expand) { opacity: 0; } .trend:is(:hover, :focus-within) :global(.expand) { opacity: 1; } @media (hover: none) { .trend :global(.expand) { opacity: 1; } }
</style>
