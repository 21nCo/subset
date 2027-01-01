<script lang="ts">
  import GithubLogoIcon from 'phosphor-svelte/lib/GithubLogoIcon';
  import Icon from './Icon.svelte';
  const maker = 'https://21n.co';
  const code = 'https://github.com/21nCo/subset';
  let { address }: { address: string } = $props();
</script>

<footer>
  <span>Built at <a href={maker} target="_blank" rel="noopener noreferrer">21n.co</a></span>
  <i aria-hidden="true">·</i>
  <span data-ui-tip="Not live yet">{address}</span>
  <i aria-hidden="true">·</i>
  <a href={code} target="_blank" rel="noopener noreferrer"><Icon icon={GithubLogoIcon} size={15} weight="fill" />Star on GitHub</a>
</footer>

<style>
  footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--ui-space-2); padding-top: var(--ui-space-4); border-top: 1px solid var(--ui-color-border-subtle); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); }
  a { display: inline-flex; align-items: center; gap: .25rem; color: var(--ui-color-text-secondary); text-decoration: none; border-radius: 2px; }
  a:hover { color: var(--ui-color-text-primary); text-decoration: underline; text-underline-offset: 3px; }
  i { font-style: normal; }
</style>
