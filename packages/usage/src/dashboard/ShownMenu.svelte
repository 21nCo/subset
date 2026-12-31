<!-- What the cards of one provider show: a switch for each limit it has, the trend and the money. Something switched off for the whole kind says so and stays off. -->
<script lang="ts">
  import EyeIcon from 'phosphor-svelte/lib/EyeIcon'; import EyeSlashIcon from 'phosphor-svelte/lib/EyeSlashIcon'; import Menu from '@subset.dev/ui/components/Menu.svelte'; import Switch from '@subset.dev/ui/components/Switch.svelte'; import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import { categoryName, partsOf, type Group, type Part } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { group, store, size = 'sm' }: { /** With everything its accounts have. */ group: Group; store: UsageStore; size?: 'sm' | 'md' } = $props();
  const parts = $derived(partsOf(group.accounts)); const off = $derived(store.offOf(group.provider.id)); const hidden = $derived(parts.filter((part) => off.includes(part.id)).length); const { category } = $derived(group.provider);
  const stopped = (part: Part) => part.id === 'trend' ? !store.lookOf(category).trends : !part.limit && category === 'coding' && !store.money && group.accounts.some((account) => account.quota?.length);
</script>

{#snippet row(part: Part)}{@const no = stopped(part)}<div class="line"><span>{part.name}{#if no}<small>Off for {categoryName(category)}</small>{/if}</span><Switch label={part.name} disabled={no} bind:checked={() => !no && !off.includes(part.id), (on) => store.setPart(group.provider.id, part.id, on)} /></div>{/snippet}

{#if parts.length}<div class="shown"><Menu icon={hidden ? EyeSlashIcon : EyeIcon} {size} label={`Show or hide on ${group.provider.name} cards${hidden ? `, ${hidden} hidden` : ''}`} form>
  <div class="parts"><h3>On {group.provider.name} cards</h3>{#each parts.filter((part) => part.limit) as part (part.id)}{@render row(part)}{/each}<div class="rest">{#each parts.filter((part) => !part.limit) as part (part.id)}{@render row(part)}{/each}</div>
    <p>{#if hidden}<TextLink variant="accent" onclick={() => { delete store.off[group.provider.id]; }}>Show everything</TextLink>{:else}An account’s own settings always list everything.{/if}</p></div></Menu></div>{/if}

<style>
  .shown { --ui-menu-width: 17rem; display: inline-flex; } .parts, .rest { display: grid; gap: var(--ui-space-3); } .rest:not(:empty) { padding-top: var(--ui-space-3); border-top: 1px solid var(--ui-color-border-subtle); } .line { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-4); font-size: var(--ui-font-size-sm); }
  h3 { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); } small { display: block; } small, p { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
</style>
