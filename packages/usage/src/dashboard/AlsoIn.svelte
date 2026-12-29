<!-- The logos of the other tools signed in to this account. The tool's name shows on hover. -->
<script lang="ts">
  import Mark from './Mark.svelte'; import { provider } from './model.js';
  let { ids }: { ids: string[] } = $props();
  const name = (id: string) => provider(id).name;
</script>

{#each ids as id (id)}<span class="tool" role="img" aria-label={`Also used in ${name(id)}`}><span class="logo"><Mark {id} size={13} /></span><span class="tip">Also in {name(id)}</span></span>{/each}

<style>
  .tool { position: relative; display: inline-flex; flex: none; } .logo { display: inline-flex; opacity: .85; } .tip { position: absolute; z-index: 6; bottom: calc(100% + 6px); left: 50%; transform: translateX(-50%); padding: .25rem .5rem; visibility: hidden; font-size: var(--ui-font-size-xs); white-space: nowrap; color: var(--ui-color-surface-canvas); background: var(--ui-color-text-primary); border-radius: var(--ui-radius-control); pointer-events: none; } .tool:hover .tip { visibility: visible; }
</style>
