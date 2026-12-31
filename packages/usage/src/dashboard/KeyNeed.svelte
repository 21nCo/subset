<!-- Where a provider's key is made: the exact kind, the least access, and one link. -->
<script lang="ts">
  import ArrowSquareOutIcon from 'phosphor-svelte/lib/ArrowSquareOutIcon';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import { keyNeed, keyWord, type Provider } from './model.js';

  let { item, lead = 'Paste' }: { item: Provider; lead?: string } = $props();
  const key = $derived(keyNeed(item.id));
  const page = $derived(item.getKey?.url ?? key.page);
  const docs = $derived(key.docs ?? item.docs);
</script>

<div class="need">
  <p><b>{lead} {key.need}</b></p>
  {#if key.also}<p>{key.also}</p>{/if}
  {#if page}
    <TextLink variant="accent" href={page} icon={ArrowSquareOutIcon}>Make the {keyWord(item.id)} at {item.name}</TextLink>
  {:else if docs}
    <TextLink variant="accent" href={docs} icon={ArrowSquareOutIcon}>Provider documentation</TextLink>
  {/if}
</div>

<style>
  .need { display: grid; justify-items: start; gap: var(--ui-space-1); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); }
  b { font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-primary); }
  p { text-wrap: pretty; }
</style>
