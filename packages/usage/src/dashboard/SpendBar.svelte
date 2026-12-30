<!-- Spend split by category: one stacked bar and its legend. -->
<script lang="ts">
  import { usd, type Category, type Totals } from './model.js';
  let { totals, legend = true, height = 10 }: { totals: Totals; legend?: boolean; height?: number } = $props();
  const parts = $derived(totals.categories.filter((item) => item.spend > 0).sort((a, b) => b.spend - a.spend));
  const color = (id: Category) => `var(--ui-usage-${id})`;
</script>

{#if parts.length}<div class="wrap">
  <span class="bar" style={`height:${height}px`} role="img" aria-label={parts.map((part) => `${part.name} ${usd(part.spend)}`).join(', ')}>
    {#each parts as part (part.id)}<i style={`flex:${part.spend};background:${color(part.id)}`} data-ui-tip={`${part.name} · ${usd(part.spend)}`}></i>{/each}
  </span>
  {#if legend}<ul>{#each parts as part (part.id)}<li><i style={`background:${color(part.id)}`}></i><span>{part.name}</span><b>{usd(part.spend)}</b></li>{/each}</ul>{/if}
</div>{/if}

<style>
  .wrap { display: grid; gap: var(--ui-space-3); }
  .bar { display: flex; gap: 2px; } .bar i { min-width: 3px; border-radius: 2px; }
  ul { display: grid; gap: var(--ui-space-1); font-size: var(--ui-font-size-sm); }
  li { display: flex; align-items: center; gap: var(--ui-space-2); color: var(--ui-color-text-secondary); }
  li i { width: .5rem; height: .5rem; border-radius: 2px; } li span { flex: 1; } li b { font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-primary); }
</style>
