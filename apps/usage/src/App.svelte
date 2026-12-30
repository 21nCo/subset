<script lang="ts">
  import '@21n/fonts/styles.css';
  import '@subset.dev/ui/base.css';
  import '@subset.dev/ui/schemes.css';
  import '@subset.dev/usage-core/dashboard/tokens.css';
  import { onMount } from 'svelte';
  import { appearanceAttributes } from '@subset.dev/ui';
  import { readUsageStatus, USAGE_VIEW_ID } from '@subset.dev/usage-core';
  import { httpClient } from '@subset.dev/usage-core/dashboard/client';
  import Gate from '@subset.dev/usage-core/dashboard/gate';
  import Home from '@subset.dev/usage-core/dashboard/home';
  import { UsageStore } from '@subset.dev/usage-core/dashboard/store';
  import Toast from '@subset.dev/usage-core/dashboard/toast';

  const embedded = new URLSearchParams(location.search).get('embedded') === '1';
  // The embedded page only receives observations. It has no access to the local API.
  const store = new UsageStore(embedded ? { status: async () => { store.say('Refresh usage in the host.'); } } : httpClient());
  let mounted = $state(false);

  function listen() {
    let origin: string;
    try { origin = new URL(document.referrer).origin; } catch { return; }
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== origin || event.data?.viewId !== USAGE_VIEW_ID) return;
      const read = readUsageStatus(event.data.status);
      if (read) store.receive(read);
      else store.error = 'The host sent invalid usage status. The last valid observation is retained.';
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }

  onMount(() => {
    // Consume #session before Home reads or writes the page address.
    const stop = store.start();
    const unsubscribe = embedded ? listen() : undefined;
    mounted = true;
    return () => { unsubscribe?.(); stop(); };
  });
</script>

<svelte:head><meta name="theme-color" content="#f5f4f0" media="(prefers-color-scheme: light)" /><meta name="theme-color" content="#141414" media="(prefers-color-scheme: dark)" /></svelte:head>

<div class="ui-root page" {...appearanceAttributes(store.appearance)}>
  {#if mounted && store.access.gate}
    <Gate {store} />
  {:else if mounted}
    <div class="host"><Home {store} bind:appearance={store.appearance} agent={embedded} /></div>
  {/if}
  <Toast {store} />
</div>

<style>
  :global(body) { margin: 0; }
  .page { min-height: 100dvh; }
  .host { container-type: inline-size; }
</style>
