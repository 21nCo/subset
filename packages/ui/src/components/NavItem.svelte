<!--
  One entry of an app menu or of a list of sections: an icon, a name and an optional count. `current` marks the open one,
  as a raised tile (`tile`) or a soft fill (`fill`). `compact` shows only the icon, for a folded menu; the name stays its
  label.
-->
<script lang="ts">
  import type { Component, Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from './Icon.svelte';
  interface Props extends HTMLButtonAttributes { name: string; icon?: Component<Record<string, unknown>>; /** Stands in for the icon, such as the app's logo. */ lead?: Snippet; meta?: string; current?: boolean; look?: 'tile' | 'fill'; size?: 'md' | 'lg'; compact?: boolean; /** Draws the name as a title. */ strong?: boolean }
  let { name, icon, lead, meta, current = false, look = 'tile', size = 'md', compact = false, strong = false, type = 'button', class: className = '', ...rest }: Props = $props();
</script>

<button {type} aria-current={current ? 'page' : undefined} aria-label={compact ? name : undefined} title={compact ? name : undefined} {...rest} class={['ui-nav-item', look, size, className, { current, compact, strong }]}>{#if lead}{@render lead()}{:else if icon}<Icon {icon} size={16} />{/if}{#if !compact}<span class="name">{name}</span>{#if meta}<span class="meta">{meta}</span>{/if}{/if}</button>

<style>
  .ui-nav-item { display: flex; align-items: center; gap: var(--ui-space-2); box-sizing: border-box; width: 100%; min-width: 0; height: var(--ui-nav-height, 2rem); padding: 0 var(--ui-space-2); font: inherit; font-size: var(--ui-font-size-sm); text-align: left; white-space: nowrap; color: var(--ui-color-text-secondary); background: none; border: 0; border-radius: var(--ui-radius-control); cursor: pointer; }
  .ui-nav-item:hover { color: var(--ui-color-text-primary); background: var(--ui-color-surface-hover); }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; } .meta { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); font-variant-numeric: tabular-nums; }
  .current { color: var(--ui-color-text-primary); } .tile.current { background: var(--ui-nav-current, var(--ui-color-surface-canvas)); box-shadow: inset 0 0 0 1px var(--ui-color-border-strong); } .fill.current { background: var(--ui-color-surface-sunken); }
  .tile.current:focus-visible { box-shadow: var(--ui-focus-ring); }
  .lg { height: 2.5rem; font-size: var(--ui-font-size-md); } .compact { justify-content: center; width: 2.25rem; height: 2.25rem; padding: 0; }
  .strong { font-size: var(--ui-font-size-md); font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-primary); } .strong:hover { background: none; }
  @media (forced-colors: active) { .current { outline: 2px solid Highlight; outline-offset: -2px; } }
</style>
