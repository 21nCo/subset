<!-- What a check is doing, or what stopped it when the key is not at fault. An error about the key itself stands at its field. -->
<script lang="ts">
  import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon';
  import CloudSlashIcon from 'phosphor-svelte/lib/CloudSlashIcon';
  import LockKeyIcon from 'phosphor-svelte/lib/LockKeyIcon';
  import WarningIcon from 'phosphor-svelte/lib/WarningIcon';
  import Icon from '@subset.dev/ui/components/Icon.svelte';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte';
  import type { KeyFail } from './keys.js';

  let { fail, text, anyway }: { fail?: KeyFail; text: string; /** Keeps the key without a check. */ anyway?: () => void } = $props();
  const icon = $derived(!fail ? ArrowClockwiseIcon : fail === 'offline' ? CloudSlashIcon
    : ['locked', 'denied', 'unsaved'].includes(fail) ? LockKeyIcon : WarningIcon);
</script>

<div class="note" class:warn={!!fail} role={fail ? 'alert' : 'status'}>
  <span class:spin={!fail}><Icon {icon} size={16} weight="bold" /></span>
  <p>{text}{#if fail === 'offline' && anyway}<TextLink variant="accent" onclick={anyway}>Add it now, check it later</TextLink>{/if}</p>
</div>

<style>
  .note { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--ui-space-2); padding: var(--ui-space-3); border-radius: var(--ui-radius-control); font-size: var(--ui-font-size-sm); background: var(--ui-color-surface-sunken); }
  .note > span { display: flex; height: 1.125rem; align-items: center; }
  p { text-wrap: pretty; overflow-wrap: anywhere; }
  p :global(.ui-text-link) { display: flex; width: max-content; margin-top: var(--ui-space-1); }
  .warn { background: var(--ui-usage-warn-soft); color: var(--ui-usage-warn-on-soft); }
  .warn > span { color: var(--ui-usage-warn-text); }
  .warn :global(.ui-text-link) { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
  .spin { animation: spin .9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
</style>
