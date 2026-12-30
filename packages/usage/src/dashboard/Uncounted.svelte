<!-- One small line where a total leaves hidden accounts out, with the way to them. -->
<script lang="ts">
  import { hiddenText } from './model.js';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  let { count, go }: { count: number; /** Opens the Accounts page; the agent view has none. */ go?: () => void } = $props();
  const text = $derived(hiddenText(count));
</script>

<p class="uncounted">{#if go}<TextLink onclick={go}>{text}</TextLink>{:else}{text}{/if}</p>

<style>.uncounted { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }</style>
