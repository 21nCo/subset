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
  import BrowserGate from '@subset.dev/ui/components/BrowserGate.svelte';
  import AllowedBrowsers from '@subset.dev/ui/components/AllowedBrowsers.svelte';
  import Icon from '@subset.dev/ui/components/Icon.svelte';
  import GithubLogoIcon from 'phosphor-svelte/lib/GithubLogoIcon';
  import { appearanceAttributes } from '@subset.dev/ui';
  import type { TimerBoardResult } from '@subset.dev/timer-core';
  import TimerBoard from '@subset.dev/timer-core/view';
  import { parseBoardAppearance, type TimerBoardAppearance } from '@subset.dev/timer-core/view-model';
  import { actions, browser, followState, type Connection } from './transport.js';

  const APPEARANCE_KEY = 'subset-timer-appearance';
  // timer.subset.dev shows as plain text until that site is deployed (as usage.subset.dev on the Usage dashboard).
  const TIMER_SITE_LIVE = false;

  let result = $state.raw<TimerBoardResult | null>(null);
  let connection = $state<Connection>('connecting');
  let appearance = $state<TimerBoardAppearance>(readAppearance());

  /** The stored appearance; a private window or blocked storage gives the defaults. */
  function readAppearance(): TimerBoardAppearance {
    try {
      return parseBoardAppearance(localStorage.getItem(APPEARANCE_KEY));
    } catch {
      return parseBoardAppearance(null);
    }
  }

  function keepAppearance(next: TimerBoardAppearance) {
    appearance = next;
    try {
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify(next));
    } catch {
      // Without storage the choice lasts for this visit.
    }
  }

  let now = $state(Date.now());
  let stopFollowing: (() => void) | undefined;
  const access = new Access({
    client: () => browser,
    fallbackCommand: 'subset timer',
    product: 'Subset Timer',
    enabled: () => true,
    forget: () => { result = null; },
    tick: () => { now = Date.now(); },
    say: () => {},
    load: follow,
  });
  function follow() {
    stopFollowing?.();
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
  {#if access.gate}
    <BrowserGate {access} {now} product="Subset Timer" description="show and change your timers" startCommand={access.command + ' serve'}>
      {#snippet mark()}<Icon icon={TimerIcon} size={32} />{/snippet}
    </BrowserGate>
  {:else}
  <main>
    <p class="status" class:unavailable={connection === 'unavailable'} role="status">
      {#if connection === 'unavailable'}Daemon unavailable — retrying…{:else if connection === 'connecting'}Connecting to the Timer daemon…{/if}
    </p>
    {#if result && connection !== 'no-session'}
      <TimerBoard {result} {actions} capabilities={{ create: true, destructive: true }} density="full" {appearance} onappearancechange={keepAppearance} pageKeys>
        {#snippet settings()}
          <AllowedBrowsers {access} {now} product="Subset Timer" />
        {/snippet}
      </TimerBoard>
    {/if}
  </main>
  <footer class="site-footer">
    <span>Built at <a href="https://21n.co" target="_blank" rel="noopener noreferrer">21n.co</a></span>
    <span aria-hidden="true">·</span>
    {#if TIMER_SITE_LIVE}<a href="https://timer.subset.dev" target="_blank" rel="noopener noreferrer">timer.subset.dev</a>{:else}<span title="Not live yet">timer.subset.dev</span>{/if}
    <span aria-hidden="true">·</span>
    <a href="https://github.com/21nCo/subset" target="_blank" rel="noopener noreferrer" class="star"><GithubLogoIcon size={15} weight="fill" aria-hidden="true" />Star on GitHub</a>
  </footer>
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
  .site-footer {
    max-width: 75rem;
    width: calc(100% - 2.5rem);
    margin: 0 auto;
    padding: var(--ui-space-4) 0 var(--ui-space-8);
    box-sizing: border-box;
    border-top: 1px solid var(--ui-color-border-subtle);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--ui-space-2);
    font-size: var(--ui-font-size-sm);
    color: var(--ui-color-text-muted);
  }
  .site-footer a {
    color: var(--ui-color-text-secondary);
    text-decoration: none;
  }
  .site-footer a:hover {
    color: var(--ui-color-text-primary);
    text-decoration: underline;
  }
  .star {
    display: inline-flex;
    align-items: center;
    gap: var(--ui-space-1);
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
  .unavailable {
    color: var(--ui-color-danger-text);
  }
</style>
