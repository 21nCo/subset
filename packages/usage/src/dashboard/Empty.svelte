<script lang="ts">
  import Button from '@subset.dev/ui/components/Button.svelte'; import Mark from './Mark.svelte'; import { provider } from './model.js'; import type { UsageStore } from './store.svelte.js';
  let { store, agent = false }: { store: UsageStore; agent?: boolean } = $props();
  const readonly = $derived(agent || store.readonly); const words = $derived(store.keys.words);
</script>
<div class="empty"><h2>See what’s left everywhere you pay for usage</h2><p>{readonly ? 'Add accounts in the dashboard on your computer. They show up here on the next refresh.' : store.keys.available ? `Add an account with a sign-in ${words.computer.replace('your', 'this')} already has, or paste a key once. Keys stay in ${words.store}.` : 'Add an account with a sign-in this computer already has or the name of the variable that holds its key. Subset never saves keys.'}</p>
  {#if !readonly}<div class="picks">{#each ['openrouter', 'claude-code', 'vercel', 'railway', 'depot'] as id (id)}<Button onclick={() => store.add(id)}><Mark {id} size={16} />{provider(id).name}</Button>{/each}</div><Button variant="primary" onclick={() => store.add()}>See all providers</Button>{/if}</div>
<style>.empty { display: grid; justify-items: center; gap: var(--ui-space-4); padding: 5rem var(--ui-space-4); text-align: center; } h2 { font-size: 1.5rem; text-wrap: balance; } p { max-width: 32rem; color: var(--ui-color-text-secondary); } .picks { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--ui-space-2); }</style>
