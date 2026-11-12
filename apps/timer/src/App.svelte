<!--
  The standalone Timer page served by `subset-timer serve`. It mounts the board (`subset.timer.board@1`)
  with the HTTP transport in transport.ts and shows the daemon's state as it changes. The person at the
  keyboard is the user, so the board may create timers and run reset and remove. The appearance chosen on
  the board (timer style, colour scheme, mode) is kept in this browser's localStorage.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { appearanceAttributes } from '@subset.dev/ui';
  import type { TimerBoardResult } from '@subset.dev/timer-core';
  import TimerBoard from '@subset.dev/timer-core/view';
  import { parseBoardAppearance, type TimerBoardAppearance } from '@subset.dev/timer-core/view-model';
  import { actions, followState, type Connection } from './transport.js';

  const APPEARANCE_KEY = 'subset-timer-appearance';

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

  onMount(() =>
    followState({
      onState: (next) => (result = next),
      onConnection: (next) => (connection = next)
    })
  );
</script>

<div class="ui-root page" {...appearanceAttributes(appearance)}>
  <main>
    <h1>Timer</h1>
    <p class="status" class:unavailable={connection === 'unavailable'} role="status">
      {#if connection === 'unavailable'}Daemon unavailable — retrying…{:else if connection === 'connecting'}Connecting to the Timer daemon…{/if}
    </p>
    {#if result}
      <TimerBoard {result} {actions} capabilities={{ create: true, destructive: true }} density="full" {appearance} onappearancechange={keepAppearance} />
    {/if}
  </main>
</div>

<style>
  :global(body) {
    margin: 0;
  }
  .page {
    min-height: 100dvh;
  }
  main {
    max-width: 75rem;
    margin: 0 auto;
    padding: var(--ui-space-3) var(--ui-space-2) var(--ui-space-6);
  }
  h1 {
    margin: var(--ui-space-2) var(--ui-space-5) 0;
    font-size: var(--ui-font-size-xl);
    font-weight: var(--ui-font-weight-bold);
  }
  .status {
    margin: 2px var(--ui-space-5) 0;
    min-height: 1.4em;
    color: var(--ui-color-text-secondary);
  }
  .unavailable {
    color: var(--ui-color-danger-text);
  }
</style>
