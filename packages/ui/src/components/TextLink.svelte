<!--
  A link or an action inside text, at the size of the text around it. `dotted` opens details, `accent` is the one thing
  to do next, `quiet` is a heading or label that leads somewhere and gets a tile on hover. With `href` it is a real link
  that opens in a new tab.
-->
<script lang="ts">
  import type { Component, Snippet } from 'svelte';
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';
  import Icon from './Icon.svelte';
  type Shared = { variant?: 'dotted' | 'accent' | 'quiet'; /** Follows the text. */ icon?: Component<Record<string, unknown>>; iconSize?: number; class?: string; title?: string; 'aria-label'?: string; children: Snippet };
  type Props = Shared & ({ href: string } & Omit<HTMLAnchorAttributes, keyof Shared | 'href'> | { href?: undefined } & Omit<HTMLButtonAttributes, keyof Shared>);
  let { variant = 'dotted', icon, iconSize = 12, href, class: className = '', children, ...rest }: Props = $props();
</script>

{#snippet body()}{@render children()}{#if icon}<Icon {icon} size={iconSize} weight="bold" />{/if}{/snippet}
{#if href}<a {href} target="_blank" rel="noopener noreferrer" {...rest as HTMLAnchorAttributes} class={`ui-text-link ${variant} ${className}`}>{@render body()}</a>
{:else}<button type="button" {...rest as HTMLButtonAttributes} class={`ui-text-link ${variant} ${className}`}>{@render body()}</button>{/if}

<style>
  .ui-text-link { display: inline-flex; align-items: center; gap: var(--ui-space-1); max-width: 100%; padding: 0; font: inherit; text-align: left; white-space: nowrap; color: inherit; background: none; border: 0; border-radius: 2px; cursor: pointer; }
  .ui-text-link :global(svg) { flex: none; }
  .dotted { text-decoration: underline dotted; text-underline-offset: 3px; } .dotted:hover { color: var(--ui-color-text-primary); }
  .accent { font-weight: var(--ui-font-weight-medium); color: var(--ui-color-accent-text); text-decoration: none; } .accent:hover { text-decoration: underline; text-underline-offset: 3px; }
  .quiet { padding: .125rem .25rem; max-width: calc(100% + .5rem); margin: 0 -.25rem; text-decoration: none; border-radius: var(--ui-radius-control); } .quiet:hover { background: var(--ui-color-surface-hover); }
</style>
