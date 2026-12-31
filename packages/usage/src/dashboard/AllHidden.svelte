<!-- A page of which every account is hidden: it says so, and shows them again or leads to them. Never the first-run page. -->
<script lang="ts">
  import EyeIcon from 'phosphor-svelte/lib/EyeIcon'; import Button from '@subset.dev/ui/components/Button.svelte';
  let { name, count, all = false, agent = false, show, go }: { /** The provider or the kind of service. */ name: string; count: number; /** Nothing at all is left to show. */ all?: boolean; agent?: boolean; show: () => void; go: () => void } = $props();
</script>

<div class="empty"><h2>{all ? count === 1 ? 'Your account is hidden' : `All ${count} accounts are hidden` : count === 1 ? `The ${name} account is hidden` : `All ${count} ${name} accounts are hidden`}</h2>
  <p>{agent ? 'Show them again on the Accounts page of the dashboard on your computer.' : `Subset still reads ${count === 1 ? 'it, so its' : 'them, so their'} history has no gap. Totals leave ${count === 1 ? 'it' : 'them'} out.`}</p>
  {#if !agent}<div><Button variant="primary" onclick={go}>Open Accounts</Button><Button icon={EyeIcon} onclick={show}>{count === 1 ? 'Show it again' : `Show all ${count}`}</Button></div>{/if}</div>

<style>.empty { display: grid; justify-items: center; gap: var(--ui-space-4); padding: 5rem var(--ui-space-4); text-align: center; } h2 { font-size: 1.5rem; text-wrap: balance; } p { max-width: 32rem; color: var(--ui-color-text-secondary); text-wrap: balance; } div > div { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--ui-space-2); }</style>
