<script lang="ts">
  import '@21n/fonts/styles.css';
  import '@subset.dev/ui/base.css';
  import '@subset.dev/ui/schemes.css';
  import '@subset.dev/usage-core/dashboard/tokens.css';
  import { onMount, untrack } from 'svelte';
  import { appearanceAttributes, DEFAULT_APPEARANCE, type Appearance } from '@subset.dev/ui';
  import Button from '@subset.dev/ui/components/Button.svelte';
  import Home from '@subset.dev/usage-core/dashboard/home';
  import { UsageStore } from '@subset.dev/usage-core/dashboard/store';
  import type { Bridge, BridgeState } from './mcp-bridge.js';

  let { bridge }: { bridge: Bridge } = $props();
  let view = $state.raw(untrack(() => bridge.state()));
  const store = new UsageStore({ status: () => bridge.refresh() });
  const appearance: Appearance = $derived({ ...DEFAULT_APPEARANCE, mode: view.theme ?? 'system' });
  const failure = $derived(view.toolError ?? (view.status ? null : view.connectError));

  // Status and history can arrive in either order. A theme or busy change alone is not a new reading.
  function sync(next: BridgeState, previous?: BridgeState) {
    if (next.status && (!previous || next.status !== previous.status || next.history !== previous.history || next.measures !== previous.measures)) {
      store.receive({ status: next.status, leftOut: next.leftOut, history: next.history, measures: next.measures });
    }
    store.busy = next.busy;
  }
  untrack(() => sync(view));
  onMount(() => {
    const stop = store.start();
    const update = (next: BridgeState) => {
      sync(next, view);
      view = next;
      if (next.closed) stop();
    };
    const unsubscribe = bridge.subscribe(update);
    update(bridge.state());
    return () => { unsubscribe(); if (!view.closed) stop(); bridge.close(); };
  });
</script>

{#snippet notice()}
  <p class="notice" role="status">{view.refreshError ? `Could not refresh: ${view.refreshError}` : view.connectError}</p>
{/snippet}

<div class="ui-root" {...appearanceAttributes(appearance)}>
  {#if failure}
    <div class="failed">
      <p class="error" role="alert">{failure}</p>
      {#if view.refreshError}{@render notice()}{/if}
      <Button size="sm" onclick={() => void bridge.refresh()} disabled={view.busy} aria-keyshortcuts="r">{view.busy ? 'Checking' : 'Refresh'}</Button>
    </div>
  {:else}
    {#if view.refreshError || view.connectError}{@render notice()}{/if}
    <div class="host"><Home {store} {appearance} agent /></div>
  {/if}
  <p class="disclosure">With <strong>Use local sign-ins</strong> on, this view also shows the accounts signed in to Claude Code, Factory Droid, the Cursor app, Devin, Pi, OpenCode, omp, and Hermes on this computer, and the Antigravity account email. Their usage endpoints are undocumented by their makers, so they may change or stop working.</p>
</div>

<style>
  :global(body) { margin: 0; }
  .ui-root { padding: var(--ui-space-4); }
  .host { container-type: inline-size; }
  /* Same width and centring as the view's main column, so all three start at the same margin. */
  .notice { max-width: 80rem; margin-inline: auto; padding-bottom: var(--ui-space-3); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); }
  .failed { display: grid; justify-items: start; gap: var(--ui-space-3); }
  .error { color: var(--ui-color-danger-text); overflow-wrap: anywhere; }
  .failed .notice { margin-inline: 0; padding: 0; }
  .disclosure { max-width: 80rem; margin: var(--ui-space-4) auto 0; font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
</style>
