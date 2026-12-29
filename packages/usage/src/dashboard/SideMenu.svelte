<!-- The app menu, in the shape our other apps use: 13px muted entries on 32px rows, 16px icons, and the open page as an outlined tile. It folds to a rail of icons. -->
<script lang="ts" module>
  import type { Component } from 'svelte'; import type { IconComponentProps } from 'phosphor-svelte';
  export interface Entry { id: string; name: string; icon: Component<IconComponentProps, {}, ''>; }
</script>
<script lang="ts">
  import SidebarSimpleIcon from 'phosphor-svelte/lib/SidebarSimpleIcon'; import NavItem from '@subset.dev/ui/components/NavItem.svelte'; import IconButton from '@subset.dev/ui/components/IconButton.svelte'; import BrandMark from '../BrandMark.svelte';
  let { sections, foot, here, go, rail = false, fold }: { sections: Array<{ label?: string; items: Entry[] }>; foot: Entry[]; /** The open page's entry. */ here: string; go: (id: string) => void; rail?: boolean; /** Folds or unfolds the menu; without it there is no brand row, as in the phone's drawer. */ fold?: () => void } = $props();
</script>

{#snippet entry(item: Entry)}<li><NavItem name={item.name} icon={item.icon} current={here === item.id} compact={rail} size={fold ? 'md' : 'lg'} onclick={() => go(item.id)} /></li>{/snippet}

<nav class="menu" class:rail class:plain={!fold} aria-label="App">
  {#if fold}<div class="brandrow"><NavItem name="Usage" strong compact={rail} aria-label="Usage, home" onclick={() => go('home')}>{#snippet lead()}<BrandMark size={24} />{/snippet}</NavItem><IconButton icon={SidebarSimpleIcon} variant="ghost" size="sm" label={rail ? 'Show the menu' : 'Hide the menu'} aria-expanded={!rail} onclick={fold} /></div>{/if}
  <div class="lists">{#each sections as section (section.label ?? '')}{#if section.items.length}<section aria-label={section.label}>{#if section.label && !rail}<h2>{section.label}</h2>{/if}<ul>{#each section.items as item (item.id)}{@render entry(item)}{/each}</ul></section>{/if}{/each}</div>
  <ul class="foot">{#each foot as item (item.id)}{@render entry(item)}{/each}</ul>
</nav>

<style>
  .menu { display: flex; flex-direction: column; box-sizing: border-box; width: 14rem; height: 100%; font-size: var(--ui-font-size-sm); }
  .brandrow { flex: none; display: flex; align-items: center; gap: .375rem; height: 3.125rem; padding: 0 var(--ui-space-2) 0 .375rem; }
  .lists { flex: 1; min-height: 0; overflow-y: auto; padding: .125rem .375rem .625rem; } h2 { padding: var(--ui-space-4) var(--ui-space-2) var(--ui-space-1); font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-muted); } ul { display: grid; gap: 2px; }
  .foot { flex: none; padding: var(--ui-space-2) .375rem .625rem; border-top: 1px solid var(--ui-color-border-default); }
  .rail { width: 3.25rem; } .rail .brandrow { flex-direction: column; height: auto; padding: var(--ui-space-3) 0 .375rem; } .rail li { display: grid; justify-items: center; } .rail section + section { margin-top: .375rem; padding-top: .375rem; border-top: 1px solid var(--ui-color-border-default); }
  .plain { width: 100%; height: auto; } .plain .lists, .plain .foot { padding-inline: 0; }
</style>
