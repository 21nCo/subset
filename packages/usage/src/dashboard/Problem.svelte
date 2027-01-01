<!-- What is wrong with an account, what to do, and when Subset tries again. Values that were read stay visible beside it. -->
<script lang="ts">
  import ClockCounterClockwiseIcon from 'phosphor-svelte/lib/ClockCounterClockwiseIcon'; import ProhibitIcon from 'phosphor-svelte/lib/ProhibitIcon'; import WarningIcon from 'phosphor-svelte/lib/WarningIcon';
  import Button from '@subset.dev/ui/components/Button.svelte'; import Icon from '@subset.dev/ui/components/Icon.svelte';
  import Text from '@subset.dev/ui/components/InlineCode.svelte'; import { stamp, readAt, aged, needsKey, nextTry, nameOf, STATE, stateText, type Account } from './model.js';
  let { account, retry, paste, named = false }: { account: Account; retry?: (id: string) => void; /** Opens the field for a new key. */ paste?: () => void; named?: boolean } = $props();
  const tone = $derived(STATE[account.state].tone);
  const icon = $derived(account.state === 'blocked' ? ProhibitIcon : ['older', 'waiting', 'down'].includes(account.state) ? ClockCounterClockwiseIcon : WarningIcon);
  const times = $derived([aged(account) ? `Values from ${stamp(readAt(account))}.` : '', account.nextReadAt ? `${nextTry(account)}.` : ''].filter(Boolean).join(' '));
</script>

{#if account.state === 'loading'}<div class="problem"><p class="plain">{named ? `${nameOf(account)}: reading` : 'Reading'} this account for the first time…</p></div>
{:else if account.state !== 'ok' && account.problem}
  <div class={`problem ${tone}`}>
    <span class="icon"><Icon {icon} size={16} weight="bold" /></span>
    <p><b>{named ? `${nameOf(account)}: ${account.waitsFor ? `waiting for ${account.waitsFor}` : STATE[account.state].label.toLowerCase()}` : stateText(account)}</b><Text text={account.problem} />{#if times}<small>{times}</small>{/if}</p>
    {#if retry && ['signed-out', 'sign-in-refused', 'sign-in-ran-out', 'key-locked', 'key-unread'].includes(account.state)}<Button size="sm" onclick={() => retry(account.id)}>{account.state.startsWith('key-') ? 'Try again' : 'Check again'}</Button>{/if}
    {#if paste && (needsKey(account) || account.gaps?.spend === 'no_permission')}<Button size="sm" variant={needsKey(account) ? 'primary' : 'secondary'} onclick={paste}>{account.state === 'key-missing' ? 'Paste the key' : 'Paste a new key'}</Button>{/if}
  </div>
{/if}

<style>
  .problem { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--ui-space-2); align-items: start; padding: var(--ui-space-3); border-radius: var(--ui-radius-control); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-primary); background: var(--ui-color-surface-sunken); }
  .bad { background: color-mix(in srgb, var(--ui-color-danger-solid) 12%, var(--ui-color-surface-canvas)); } .bad .icon { color: var(--ui-color-danger-text); }
  .warn { background: var(--ui-usage-warn-soft); color: var(--ui-usage-warn-on-soft); } .warn .icon { color: var(--ui-usage-warn-text); }
  .plain { grid-column: 1 / -1; } .icon { margin-top: 2px; } p { min-width: 0; overflow-wrap: break-word; } b, small { display: block; } b { font-weight: var(--ui-font-weight-medium); } small { margin-top: .125rem; font-size: var(--ui-font-size-xs); }
  .problem :global(button) { grid-column: 2; justify-self: start; }
</style>
