<!-- Settings as a dialog over the page you are on, with its own menu of sections on the left. Appearance opens as a sheet beside the app instead, so its changes show behind it. On a phone the menu and a section take turns. -->
<script lang="ts">
  import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon'; import CaretLeftIcon from 'phosphor-svelte/lib/CaretLeftIcon'; import CaretRightIcon from 'phosphor-svelte/lib/CaretRightIcon'; import BrowsersIcon from 'phosphor-svelte/lib/BrowsersIcon'; import ClockCounterClockwiseIcon from 'phosphor-svelte/lib/ClockCounterClockwiseIcon'; import PaletteIcon from 'phosphor-svelte/lib/PaletteIcon'; import RobotIcon from 'phosphor-svelte/lib/RobotIcon'; import SignInIcon from 'phosphor-svelte/lib/SignInIcon';
  import type { Appearance } from '@subset.dev/ui'; import { tick, type Snippet } from 'svelte';
  import Button from '@subset.dev/ui/components/Button.svelte'; import Icon from '@subset.dev/ui/components/Icon.svelte'; import IconButton from '@subset.dev/ui/components/IconButton.svelte'; import ListButton from '@subset.dev/ui/components/ListButton.svelte'; import SegmentedControl from '@subset.dev/ui/components/SegmentedControl.svelte'; import Switch from '@subset.dev/ui/components/Switch.svelte';
  import Browsers from './Browsers.svelte'; import Text from '@subset.dev/ui/components/InlineCode.svelte';
  import { accountName } from './login-start.svelte.js';
  import Look from './Look.svelte'; import type { Entry } from './SideMenu.svelte'; import type { UsageStore } from './store.svelte.js';
  let { store, appearance = $bindable(), phone = false, look }: { store: UsageStore; appearance: Appearance; phone?: boolean; /** Opens Appearance beside the app. */ look: () => void } = $props();
  const all = $derived<Array<{ label?: string; items: Entry[] }>>([
    { items: [{ id: 'refresh', name: 'Refresh', icon: ArrowClockwiseIcon }, ...(store.readonly ? [] : [{ id: 'signins', name: 'Local sign-ins', icon: SignInIcon }, { id: 'browsers', name: 'Browsers', icon: BrowsersIcon }, { id: 'history', name: 'History', icon: ClockCounterClockwiseIcon }])] },
    { label: 'Customization', items: [{ id: 'look', name: 'Appearance', icon: PaletteIcon }, ...(store.readonly ? [] : [{ id: 'agent', name: 'In your agent', icon: RobotIcon }])] }
  ]);
  let sure = $state(false); let picked = $state<string | null>(null); const at = $derived(picked ?? (phone ? null : 'refresh')); const name = $derived(all.flatMap((group) => group.items).find((item) => item.id === at)?.name ?? '');
  const go = (id: string) => { if (id === 'look' && !phone) look(); else { sure = false; picked = id; } };
  let historyControls = $state<HTMLSpanElement>();
  const confirmClear = async (next: boolean) => { sure = next; await tick(); historyControls?.querySelector('button')?.focus(); };
  const clearHistory = async () => {
    const cleared = await store.clearHistory();
    if (at === 'history' && sure) await confirmClear(!cleared);
  };
  const agentConfig = JSON.stringify({ mcpServers: { 'subset-usage': { command: 'npx', args: ['-y', 'subset.dev', 'usage', 'mcp'] } } }, null, 2);
  const loginText = $derived.by(() => {
    const { on, reason } = store.login;
    if (on) return 'Subset Usage runs in the background on this Mac, also after a restart. Turn this off and it won’t start at your next login.';
    if (reason === 'npx') return 'Install Subset Usage first with `npm install -g @subset.dev/usage`, then start it with `subset-usage`.';
    if (reason === 'moved') return 'It no longer starts, because Subset Usage moved. Turn it on again.';
    return `Subset Usage stops when its terminal closes or the Mac restarts. Then run \`${store.access.command}\` in the terminal. It starts and opens in your default browser.`;
  });
</script>

{#snippet row(title: string, text: string, control: Snippet)}<div class="row"><div class="what"><h3>{title}</h3><p><Text {text} /></p></div><div class="control">{@render control()}</div></div>{/snippet}

<div class="settings" class:phone>
  {#if !phone || !at}<nav class="index" aria-label="Settings">
    {#each all as group (group.label ?? '')}<section>{#if group.label}<h2>{group.label}</h2>{/if}<ul>{#each group.items as item (item.id)}<li><ListButton selected={at === item.id} aria-current={at === item.id ? 'page' : undefined} aria-haspopup={item.id === 'look' && !phone ? 'dialog' : undefined} onclick={() => go(item.id)}><Icon icon={item.icon} size={18} /><span class="name">{item.name}</span><Icon icon={CaretRightIcon} size={14} /></ListButton></li>{/each}</ul></section>{/each}
  </nav>{/if}
  {#if at}<div class="pane"><header>{#if phone}<IconButton icon={CaretLeftIcon} label="Settings" variant="ghost" onclick={() => { picked = null; }} />{/if}<h2>{name}</h2></header>
    {#if at === 'refresh'}
      {#if !store.readonly}{#snippet every()}<SegmentedControl label="Refresh by itself" hideLabel options={[{ value: '0', label: 'Off' }, { value: '5', label: '5 min' }, { value: '15', label: '15 min' }, { value: '30', label: '30 min' }]} bind:value={store.autoRefresh} />{/snippet}{@render row('Refresh by itself', 'Reads every account again while this tab is visible. A provider that asks Subset to wait is left alone until its next try.', every)}{/if}
      {#if !phone}{#snippet key()}<kbd>R</kbd>{/snippet}{@render row('Refresh now', 'Press R on any page that shows your accounts.', key)}{/if}
      {#if !store.readonly && store.login.supported}
        {#snippet login()}<Switch label="Start when you log in" bind:checked={() => store.login.on, (on) => void store.login.set(on)} disabled={store.login.saving || store.login.reason === 'npx'} />{/snippet}{@render row('Start when you log in', loginText, login)}
        {#if store.login.problem}<p class="problem" role="alert">{store.login.problem}</p>{/if}
        {#if store.login.on && store.login.byVariable.length && store.keys.available}
          {@const accounts = store.login.byVariable}{@const one = accounts.length === 1}
          <div class="vars">
            <p>{accounts.length > 2 ? `${accounts.length} accounts` : accounts.map(accountName).join(' and ')} {one ? 'reads its key from a variable' : 'read their keys from variables'}. Subset can’t see variables when it starts by itself, so copy {one ? 'that key' : 'those keys'} to {store.keys.words.store}.</p>
            <Button size="sm" aria-disabled={store.login.copying} onclick={() => void store.login.copyKeys()}>{store.login.copying ? 'Copying…' : one ? 'Copy the key' : `Copy ${accounts.length} keys`}</Button>
          </div>
        {/if}
      {/if}
    {:else if at === 'signins'}
      {#snippet local()}<Switch label="Use local sign-ins" bind:checked={store.localSignIns} disabled={store.savingLocal} />{/snippet}{@render row('Use local sign-ins', 'Reads the sign-ins that Claude Code, Codex, Amp, Factory Droid, the Cursor app, Devin, Pi, OpenCode, omp and Hermes keep on this computer, and the Antigravity CLI’s signed-in email. Subset never changes or saves them. Some of the usage endpoints are undocumented.', local)}
    {:else if at === 'browsers'}<Browsers {store} />
    {:else if at === 'history'}
      {#snippet clear()}<span class="two" bind:this={historyControls}>{#if sure}<Button size="sm" disabled={store.actionBusy} onclick={() => void confirmClear(false)}>Keep</Button><Button size="sm" variant="danger" disabled={store.actionBusy} onclick={() => void clearHistory()}>Clear history</Button>{:else}<Button size="sm" disabled={store.actionBusy} onclick={() => void confirmClear(true)}>Clear history…</Button>{/if}</span>{/snippet}{@render row('Clear history', sure ? 'This can’t be undone. Trend charts and activity start again from the next reading.' : 'Deletes the eight days of quota, balance and spend readings kept on this computer.', clear)}
    {:else if at === 'agent'}
      {#snippet agent()}<Button size="sm" onclick={() => void store.copy(agentConfig)}>Copy MCP configuration</Button>{/snippet}{@render row('Agent view', 'Add Subset Usage as a local MCP server in your agent’s settings. Ask for usage to see the same accounts, read only, in a chat that supports MCP Apps.', agent)}
    {:else}<Look {store} bind:appearance />{/if}
  </div>{/if}
</div>

<style>
  .settings { display: grid; grid-template-columns: 13rem minmax(0, 1fr); height: min(26rem, calc(100dvh - 9rem)); font-size: var(--ui-font-size-sm); border-top: 1px solid var(--ui-color-border-default); margin: 0 calc(var(--ui-space-5) * -1) calc(var(--ui-space-5) * -1); }
  .index { display: grid; gap: var(--ui-space-4); align-content: start; padding: var(--ui-space-3); overflow-y: auto; border-right: 1px solid var(--ui-color-border-default); background: var(--ui-color-surface-raised); } .index h2 { padding: 0 var(--ui-space-2) var(--ui-space-1); font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-medium); color: var(--ui-color-text-muted); } ul { display: grid; gap: 2px; } .name { flex: 1; }
  .pane { box-sizing: border-box; min-width: 0; padding: var(--ui-space-4) var(--ui-space-5) var(--ui-space-5); overflow-y: auto; overscroll-behavior: contain; } .pane > header { display: flex; align-items: center; gap: var(--ui-space-1); min-height: 2rem; } .pane > header h2 { font-size: var(--ui-font-size-md); }
  .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--ui-space-3) var(--ui-space-5); padding: var(--ui-space-3) 0; } .row + .row { border-top: 1px solid var(--ui-color-border-default); } .what { flex: 1 1 14rem; min-width: 0; } h3 { font-size: var(--ui-font-size-sm); font-weight: var(--ui-font-weight-medium); } p { color: var(--ui-color-text-secondary); } .control { flex: none; max-width: 100%; }
  .vars { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-2) var(--ui-space-4); padding: var(--ui-space-3); border-radius: var(--ui-radius-control); background: var(--ui-usage-warn-soft); } .vars p { flex: 1 1 14rem; color: var(--ui-usage-warn-on-soft); text-wrap: pretty; } .problem { padding-bottom: var(--ui-space-3); color: var(--ui-color-danger-text); }
  .two { display: flex; gap: var(--ui-space-2); } kbd { display: grid; place-items: center; min-width: 1.5rem; height: 1.5rem; font: inherit; font-size: var(--ui-font-size-xs); border: 1px solid var(--ui-color-border-strong); border-radius: .25rem; background: var(--ui-color-surface-canvas); }
  .phone { display: block; height: auto; min-height: 18rem; } .phone .index { border: 0; background: none; } .phone .index :global(.ui-list-button) { min-height: 2.75rem; } .phone .pane > header { margin-left: calc(var(--ui-space-2) * -1); }
</style>
