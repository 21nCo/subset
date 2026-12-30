<!-- The bar styles as tiles, each drawn with the same sample limit. -->
<script lang="ts">
  import PictureTile from '@subset.dev/ui/components/PictureTile.svelte'; import { BAR_STYLES, type BarStyle } from './bars.js'; import Meter from './Meter.svelte';
  let { value = $bindable(), percent = 'used' }: { value: BarStyle; percent?: 'used' | 'left' } = $props();
  const name = $props.id();
</script>

<div class="tiles" role="radiogroup" aria-label="Usage bars">{#each BAR_STYLES as style (style.id)}<PictureTile {name} value={style.id} label={style.name} bind:group={value}><Meter value={percent === 'used' ? 64 : 36} {percent} label={style.name} bars={style.id} coarse /></PictureTile>{/each}</div>

<style>
  .tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--ui-space-3); }
</style>
