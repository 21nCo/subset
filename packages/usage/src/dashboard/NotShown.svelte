<!-- One line for accounts a newer server sent that this page can't show at all. -->
<script lang="ts">
  import { omittedText } from './model.js';
  let { count }: { count: number } = $props();
</script>

{#if count}<p>{omittedText(count)}.</p>{/if}

<style>p { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); padding: var(--ui-space-2) var(--ui-space-3); border-radius: var(--ui-radius-control); background: var(--ui-color-surface-sunken); }</style>
