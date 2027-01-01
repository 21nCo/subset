<!--
  The standalone Timer page served by `subset-timer serve`. It mounts the board (`subset.timer.board@1`)
  with the HTTP transport in transport.ts and shows the daemon's state as it changes. The person at the
  keyboard is the user, so the board may create timers and run reset and remove. The appearance chosen on
  the board (timer style, colour scheme, mode) is kept in this browser's localStorage. Without a session, the page
  asks the person to allow this browser.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import TimerIcon from 'phosphor-svelte/lib/TimerIcon';
  import { Access } from '@subset.dev/local-access/browser-access';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import BrowserGate from '@subset.dev/ui/components/BrowserGate.svelte';
  import AllowedBrowsers from '@subset.dev/ui/components/AllowedBrowsers.svelte';
  import Icon from '@subset.dev/ui/components/Icon.svelte';
  import SiteFooter from '@subset.dev/ui/components/SiteFooter.svelte';
  import Tooltips from '@subset.dev/ui/components/Tooltips.svelte';
  import { appearanceAttributes, rememberAppearance } from '@subset.dev/ui';
  import type { TimerBoardResult } from '@subset.dev/timer-core';
  import TimerBoard from '@subset.dev/timer-core/view';
  import { parseBoardAppearance, type TimerBoardAppearance } from '@subset.dev/timer-core/view-model';
  import { actions, browser, followState, type Connection } from './transport.js';

  const savedAppearance = rememberAppearance('subset-timer-appearance', parseBoardAppearance, JSON.stringify);
  let result = $state.raw<TimerBoardResult | null>(null);
  let connection = $state<Connection>('connecting');
  let appearance = $state<TimerBoardAppearance>(savedAppearance.read());

  function keepAppearance(next: TimerBoardAppearance) {
    appearance = next;
    savedAppearance.write(next);
  }

  let now = $state(Date.now());
  let stopFollowing: (() => void) | undefined;
  let shown = $state(false);
  const access = new Access({
    client: () => browser,
    fallbackCommand: 'subset timer',
    product: 'Subset Timer',
    enabled: () => true,
    forget: () => { shown ||= result !== null; result = null; },
    tick: () => { now = Date.now(); },
    say: () => {},
    load: follow,
  });
  function follow() {
    stopFollowing?.();
    connection = 'connecting';
    stopFollowing = followState({
      onState: (next) => (result = next),
      onConnection: (next) => {
        connection = next;
        if (next === 'no-session') access.close();
        if (next === 'live' && access.gate) access.open();
      }
    });
  }

  onMount(() => {
    follow();
    const tick = setInterval(() => { now = Date.now(); }, 1000);
    return () => { clearInterval(tick); stopFollowing?.(); access.stop(); };
  });
</script>

<div class="ui-root page" {...appearanceAttributes(appearance)}>
  <Tooltips />
  {#if access.gate}
    <BrowserGate {access} {now} again={shown} product="Subset Timer" description="show and change your timers" startCommand={access.command + ' serve'}>
      {#snippet mark()}<Icon icon={TimerIcon} size={32} />{/snippet}
    </BrowserGate>
  {:else}
  <main>
    <p class="status" class:unavailable={connection === 'unavailable' || connection === 'stalled'} role="status">
      {#if connection === 'unavailable'}Timer is not answering. Trying again…{:else if connection === 'connecting'}Connecting to Timer…{:else if connection === 'stalled'}Timer didn’t receive a state update.{/if}
    </p>
    {#if connection === 'stalled'}
      <div class="startup-retry"><Button size="sm" onclick={follow}>Try again</Button></div>
    {/if}
    {#if result && connection !== 'no-session'}
      <TimerBoard {result} {actions} stale={connection !== 'live'} capabilities={{ create: true, destructive: true }} density="full" {appearance} onappearancechange={keepAppearance} pageKeys>
        {#snippet settings()}
          <AllowedBrowsers {access} {now} product="Subset Timer" />
        {/snippet}
      </TimerBoard>
    {/if}
  </main>
  <div class="footer"><SiteFooter address="timer.subset.dev" /></div>
  {/if}
</div>

<style>
  :global(body) {
    margin: 0;
  }
  .page {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }
  main {
    flex: 1;
    width: 100%;
    box-sizing: border-box;
  }
  .footer {
    max-width: 75rem;
    width: calc(100% - 2.5rem);
    margin: 0 auto;
    padding-bottom: var(--ui-space-8);
  }
  main {
    max-width: 75rem;
    margin: 0 auto;
    padding: var(--ui-space-3) var(--ui-space-2) var(--ui-space-6);
  }
  /* Kept rendered when empty (it is the page's live region), only without a margin. */
  .status:empty {
    margin: 0;
  }
  .status {
    margin: 0 var(--ui-space-5);
    color: var(--ui-color-text-secondary);
  }
  .startup-retry { margin: var(--ui-space-3) var(--ui-space-5) 0; }
  .unavailable {
    color: var(--ui-color-danger-text);
  }
</style>
