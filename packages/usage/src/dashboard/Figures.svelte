<!-- A strip of a few headline figures above a page's lists: what it is, the figure, and which account it is about. -->
<script lang="ts" module>
  import type { Tone } from './model.js';
  export interface Figure { label: string; value: string; note?: string; tone?: Tone; /** Nothing to show: the value says why, quietly. */ none?: boolean; }
</script>
<script lang="ts">
  let { items, label }: { items: Figure[]; label: string } = $props();
  /** On phones, two to a row. A long quiet value takes a row of its own, and so does the last short one when it has no partner. */
  const long = (item: Figure) => !!item.none && item.value.length > 20; const short = $derived(items.filter((item) => !long(item))); const wide = (item: Figure) => long(item) || (short.length % 2 === 1 && item === short.at(-1));
</script>

{#if items.length}<dl class="figures" style={`--n:${items.length}`} aria-label={label}>{#each items as item (item.label)}<div class:wide={wide(item)}><dt>{item.label}</dt><dd class={item.none ? 'none' : item.tone ? `t-${item.tone} hot` : ''} data-ui-tip={item.value.length > 24 ? item.value : undefined}>{item.value}</dd>{#if item.note}<dd class="note">{item.note}</dd>{/if}</div>{/each}</dl>{/if}

<style>
  .figures { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); overflow: hidden; } .figures > div { min-width: 0; padding: var(--ui-space-3) var(--ui-space-5); } /* Each cell draws its top and left line; the outer ones are cut off. */ .figures > div { margin: -1px 0 0 -1px; border: 0 solid var(--ui-color-border-default); border-width: 1px 0 0 1px; }
  dt { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); } dd { overflow: hidden; text-overflow: ellipsis; font-size: 1.375rem; font-weight: var(--ui-font-weight-bold); line-height: 1.4; letter-spacing: -.01em; } .hot { color: var(--tone-text); } .none { font-size: var(--ui-font-size-sm); white-space: nowrap; line-height: 1.925rem; font-weight: var(--ui-font-weight-regular); letter-spacing: 0; color: var(--ui-color-text-muted); } .note { font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-regular); letter-spacing: 0; color: var(--ui-color-text-muted); }
  @container (max-width: 760px) { .figures { grid-template-columns: repeat(2, minmax(0, 1fr)); } .figures > div { padding: var(--ui-space-3) var(--ui-space-4); } .figures > .wide { grid-column: 1 / -1; } }
</style>
