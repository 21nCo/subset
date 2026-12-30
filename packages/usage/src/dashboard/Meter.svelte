<!-- How full a limit is, in the bar style chosen in Appearance. It fills with what is used or with what is left, as the setting says; its colour always follows what is used. Dots and ticks keep their size and sit close together, so they never stretch over a card. -->
<script lang="ts">
  import { chosenBars, placeOf, type BarStyle } from './bars.js'; import { percentText, shown, tone } from './model.js';
  let { value, label, percent = 'used', height = 10, bars, coarse = false, track = false }: { /** Percent used. */ value: number; label: string; percent?: 'used' | 'left'; height?: number; /** Draws this style instead of the chosen one, for the picker's samples. */ bars?: BarStyle; /** Half the marks, for a short bar. */ coarse?: boolean; /** A limit on a card: segments sit wider apart, and the small styles take their own place. */ track?: boolean } = $props();
  const chosen = chosenBars(); const style = $derived(bars ?? chosen?.style ?? 'segments'); const place = $derived(track ? placeOf(style) : null);
  const count = $derived(style === 'segments' ? (coarse ? 10 : 20) : style === 'dots' ? (coarse ? 10 : 20) : style === 'ticks' ? (coarse || place === 'inline' ? 20 : 40) : 0);
  const fill = $derived(Math.min(100, shown(value, percent))); const on = $derived(fill <= 0 ? 0 : Math.max(1, Math.round(fill / 100 * count)));
</script>

<span class={`meter ${style} ${place ? `at-${place}` : ''} t-${tone(value)}`} class:track style={`--n:${count};--h:${height}px;--fill:${fill}%`} role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow={fill} aria-label={label} aria-valuetext={`${percentText(fill)} ${percent}`}>
  {#each { length: count } as _, index}<i class:on={index < on}></i>{:else}<b></b>{/each}
</span>

<style>
  /* A red as deep as today's, so a full bar stands out from the amber ones. */ .meter.t-bad { --tone: color-mix(in srgb, var(--ui-color-danger-solid) 45%, var(--ui-color-danger-text)); }
  .meter { display: grid; align-items: center; height: var(--h); width: 100%; } i { background: var(--ui-usage-off); } .on { background: var(--tone); }
  .segments { grid-template-columns: repeat(var(--n), minmax(0, 1fr)); gap: 2px; align-items: stretch; } .segments i { border-radius: 1.5px; } .segments.track { gap: 3px; }
  .dots, .ticks { --mark: 5px; --per: initial; width: max-content; height: auto; grid-template-columns: repeat(var(--per, var(--n)), var(--mark)); gap: 3px; } .dots i { aspect-ratio: 1; border-radius: 50%; } .dots.at-side { --per: 5; gap: 2px; }
  .ticks { --mark: 2px; gap: 2px; } .ticks i { height: 10px; border-radius: 1px; }
  .solid b { height: calc(var(--h) - 2px); border-radius: 99px; background: linear-gradient(var(--tone), var(--tone)) 0 / var(--fill) 100% no-repeat var(--ui-usage-off); }
  .line b { position: relative; height: 2px; border-radius: 1px; background: linear-gradient(var(--tone), var(--tone)) 0 / var(--fill) 100% no-repeat var(--ui-usage-off); } .line b::after { content: ''; position: absolute; top: 50%; left: clamp(4px, var(--fill), 100% - 4px); width: 8px; height: 8px; border-radius: 50%; background: var(--tone); transform: translate(-50%, -50%); }
  .ring { --hole: 62%; width: var(--ring, 1.25rem); height: var(--ring, 1.25rem); } .ring b { width: 100%; height: 100%; border-radius: 50%; background: conic-gradient(var(--tone) var(--fill), var(--ui-usage-off) 0); mask: radial-gradient(closest-side, transparent var(--hole), #000 calc(var(--hole) + 1px)); } .ring.at-pairs { --ring: 2.75rem; --hole: 82%; }
  @media (forced-colors: active) { .meter.t-bad { --tone: Highlight; } .on { background: Highlight; } i:not(.on) { background: GrayText; } b { forced-color-adjust: none; } }
</style>
