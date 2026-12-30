<!-- A balance over the last eight days as a line, or spend as one bar a day. A day without a reading is a gap: never a zero, and no line runs across it. -->
<script lang="ts">
  import type { GraphDay, Unit } from './model.js'; import { dayText, graphText, daysHeld, starts } from './graphs.js';
  let { past, days, unit = 'USD', bars = false, height = 32, label }: { past: Array<number | null>; days: GraphDay[]; unit?: Unit; bars?: boolean; height?: number; label: string } = $props();
  const id = $props.id(); const read = $derived(past.filter((value) => value !== null)); const wait = $derived(starts(past, bars));
  const high = $derived(Math.max(0, ...read) || 1); /** Below zero there is always enough room to see how far. */ const low = $derived(Math.min(0, ...read) < 0 ? Math.min(Math.min(...read) * 1.3, high * -.3) : 0);
  const y = (value: number) => 100 - (value - low) / (high - low) * 100; const x = (index: number) => (index + .5) / past.length * 100;
  /** Unbroken runs of readings, so a day without one is a gap in the line. */
  const runs = $derived(past.reduce<number[][]>((all, value, index) => { if (value === null) return all; if (index && past[index - 1] !== null) all.at(-1)!.push(index); else all.push([index]); return all; }, []));
  const line = (run: number[]) => run.map((index, at) => `${at ? 'L' : 'M'}${x(index)} ${y(past[index]!)}`).join('');
  const dots = $derived([...new Set([...runs.filter((run) => run.length === 1).map((run) => run[0]), ...(past.at(-1) !== null ? [past.length - 1] : [])])]);
</script>

{#if wait}<span class="wait">{wait}</span>{:else}<span class="trace">
  <span class="plot" class:bars class:deep={low < 0} style={`height:${height}px`} role="img" aria-label={`${label}. ${graphText(days, unit)}`}>
    {#if bars}{#each days as day, index (day.date)}
      {@const span = Math.min(index + 1, daysHeld(past, index, days))}
      <span class="slot" style:grid-column={`${index + 1} / span 1`} data-ui-tip={dayText(day, unit)}>
        {#if day.amount !== null}<i class:now={day.today} class:range={span > 1} style:width={`calc(${span * 100}% + ${(span - 1) * 2}px)`} style:height={`${day.amount / high * 100}%`}></i>{/if}
      </span>
    {/each}
    {:else}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <clipPath id={`${id}-over`}><rect x="0" y="-20" width="100" height={y(0) + 20} /></clipPath><clipPath id={`${id}-under`}><rect x="0" y={y(0)} width="100" height="120" /></clipPath>
        {#each low < 0 ? ['over', 'under'] : ['over'] as side}<g class={side} clip-path={low < 0 ? `url(#${id}-${side})` : undefined}>{#each runs.filter((run) => run.length > 1) as run}<path class="area" d={`${line(run)}L${x(run.at(-1)!)} ${y(0)}L${x(run[0])} ${y(0)}Z`} /><path class="line" d={line(run)} />{/each}</g>{/each}
        {#if low < 0}<path class="zero" d={`M0 ${y(0)}L100 ${y(0)}`} />{/if}</svg>
      {#each dots as index}<span class="dot" class:under={past[index]! < 0} style={`left:${x(index)}%;top:${y(past[index]!)}%`}></span>{/each}<span class="hits">{#each days as day (day.date)}<span data-ui-tip={dayText(day, unit)}></span>{/each}</span>{/if}
  </span>
</span>{/if}

<style>
  .trace { display: block; min-width: 0; } .plot { position: relative; display: block; width: 100%; border-bottom: 1px solid var(--ui-color-border-default); } .deep { border-bottom-color: transparent; } .bars { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 2px; }
  .slot { display: flex; min-width: 0; align-items: flex-end; justify-content: center; } .slot:has(.range) { justify-content: flex-end; } .slot .range { flex: none; max-width: none; position: relative; } .slot i { width: 100%; max-width: 1.5rem; border-radius: 3px 3px 0 0; background: var(--ui-color-accent-solid); } .slot .now { opacity: .45; } .slot:hover i { opacity: .75; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; } .over { --line: var(--ui-color-accent-solid); } .under { --line: var(--ui-color-danger-solid); } .line { fill: none; stroke: var(--line); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; } .area { fill: var(--line); opacity: .12; } .zero { stroke: var(--ui-color-text-muted); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .dot { position: absolute; width: 6px; height: 6px; margin: -3px 0 0 -3px; border-radius: 50%; background: var(--line, var(--ui-color-accent-solid)); box-shadow: 0 0 0 2px var(--ui-color-surface-raised); } .hits { position: absolute; inset: 0; display: flex; } .hits > span { flex: 1; }
  .wait { font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-regular); letter-spacing: 0; color: var(--ui-color-text-muted); }
  @media (forced-colors: active) { .slot i, .dot { forced-color-adjust: none; background: Highlight; } .line { forced-color-adjust: none; stroke: Highlight; } .area { fill: none; } }
</style>
