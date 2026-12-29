<!-- The lines above a page: the first-run question about local sign-ins, a refresh that failed, and a ChatGPT sign-in under way. -->
<script lang="ts">
  import ArrowSquareOutIcon from 'phosphor-svelte/lib/ArrowSquareOutIcon'; import Button from '@subset.dev/ui/components/Button.svelte'; import TextLink from '@subset.dev/ui/components/TextLink.svelte'; import type { UsageStore } from './store.svelte.js';
  let { store, agent = false }: { store: UsageStore; agent?: boolean } = $props();
  const local = $derived(!agent && !store.readonly);
  const showingValues = $derived(store.visible.some((account) => !!(account.quota?.length || account.credits?.length || account.spends?.length || account.caps?.length || account.includes?.length)));
</script>

{#if store.asking && local}<div class="notice" role="region" aria-label="Local sign-ins"><div><strong>Read the sign-ins already on this computer?</strong><p>Subset can show live usage from the logins Claude Code, Codex, Amp, Factory Droid, the Cursor app, Devin, Pi, OpenCode, omp and Hermes keep locally, and the Antigravity CLI’s signed-in email. Subset uses the tools’ commands or reads their sign-in data for usage only. Some of these endpoints are undocumented and may change or stop working. You can change this in Settings.</p></div><span class="act"><Button variant="primary" disabled={store.savingLocal} onclick={() => void store.answer(true)}>Use local sign-ins</Button><Button disabled={store.savingLocal} onclick={() => void store.answer(false)}>Not now</Button></span></div>{/if}
{#if store.error}<div class="notice bad" role="alert"><p>{store.error}{#if showingValues}{' '}These are the last values it read.{/if}</p><span class="act"><Button size="sm" disabled={store.busy} onclick={() => void store.refresh()}>{store.busy ? 'Trying…' : 'Retry'}</Button></span></div>{/if}
{#if store.historyHidden}<p role="status">Readings from local sign-ins are hidden while Use local sign-ins is off.</p>{/if}
{#if local && store.signIn}{@const signIn = store.signIn}
  {#if signIn.state === 'error'}<div class="notice bad" role="alert"><div><strong>Sign-in failed</strong><p>{signIn.failed}</p></div><span class="act"><Button onclick={() => store.dismissConnection()}>Dismiss</Button></span></div>
  {:else if store.signInActive}<div class="notice" role="status"><div><strong>{signIn.state === 'starting' ? 'Preparing ChatGPT sign-in…' : signIn.state === 'validating' ? 'Finishing sign-in…' : 'Waiting for ChatGPT sign-in'}</strong><p>Sign in with the ChatGPT account you want to add. This page updates when the sign-in completes.</p></div><span class="act">{#if signIn.state === 'pending' && signIn.authUrl}<TextLink class="continue" variant="accent" icon={ArrowSquareOutIcon} iconSize={18} href={signIn.authUrl}>Continue with ChatGPT</TextLink>{/if}{#if signIn.state === 'starting' || signIn.state === 'pending'}<Button disabled={store.recovering} onclick={() => void store.cancelConnection()}>Cancel</Button>{/if}</span></div>{/if}
{/if}

<style>
  .notice { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-3) var(--ui-space-5); padding: var(--ui-space-3) var(--ui-space-4); border: 1px solid var(--ui-color-border-default); border-radius: var(--ui-radius-panel); background: var(--ui-color-surface-raised); } .notice > :first-child { flex: 1 1 24rem; } strong { font-weight: var(--ui-font-weight-medium); } p { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); text-wrap: pretty; } .act { display: flex; flex-wrap: wrap; gap: var(--ui-space-2); }
  .bad { border-color: color-mix(in srgb, var(--ui-color-danger-solid) 45%, var(--ui-color-border-default)); background: color-mix(in srgb, var(--ui-color-danger-solid) 8%, var(--ui-color-surface-canvas)); } .bad p { text-wrap: balance; color: var(--ui-color-text-primary); }
  .act :global(.continue) { box-sizing: border-box; justify-content: center; gap: var(--ui-space-2); height: var(--ui-control-height); padding: 0 var(--ui-space-4); border: 1px solid var(--ui-color-accent-solid); border-radius: var(--ui-radius-control); color: var(--ui-color-accent-contrast); background: var(--ui-color-accent-solid); }
</style>
