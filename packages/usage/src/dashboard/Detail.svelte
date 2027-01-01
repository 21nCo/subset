<!-- One account in full: all measures, source and state. The direction decides where it sits. -->
<script lang="ts">
  import { tick } from 'svelte'; import KeyNote from './KeyNote.svelte'; import KeyPanel from './KeyPanel.svelte'; import { aboutKey, stopText, type KeyStop } from './keys.js';
  import { provideBars } from './bars.js';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte'; import PencilSimpleIcon from 'phosphor-svelte/lib/PencilSimpleIcon';
  import Button from '@subset.dev/ui/components/Button.svelte'; import TextField from '@subset.dev/ui/components/TextField.svelte'; import AlsoIn from './AlsoIn.svelte';
  import Mark from './Mark.svelte'; import Measures from './Measures.svelte'; import Problem from './Problem.svelte'; import Status from './Status.svelte'; import Text from '@subset.dev/ui/components/InlineCode.svelte'; import TrendBlock from './TrendBlock.svelte'; import { cardTrend, moneyTrends, trendLater } from './trend.js';
  import { bankedText, collectorHint, dayStamp, upper, stale, statusLineJson, wrapperScript, exact, readAt, keepsKey, nameOf, needsKey, provider, sinceText, sourceText, unavailableText, type Account } from './model.js';
  import type { UsageStore } from './store.svelte.js';
  let { account, store, wide = false, head = true, readonly = false, onCollectorChange }: { account: Account; store: UsageStore; wide?: boolean; head?: boolean; readonly?: boolean; onCollectorChange?: () => void } = $props();
  const look = $derived(store.lookOf(provider(account.provider).category)); provideBars({ get style() { return look.bars; } });
  let naming = $state(false); let name = $state(''); let busy = $state(false);
  const profile = $derived(account.profile);
  const locked = $derived(readonly || store.readonly || !profile);
  const collector = $derived(account.collector);
  const changeable = $derived(collector && ['installed', 'not-installed', 'replaced'].includes(collector.state));
  let root = $state<HTMLElement>(); let panel = $state<'paste' | 'remove' | null>(null);
  let copying = $state(false); let uncopied = $state.raw<KeyStop | null>(null);
  const words = $derived(store.keys.words);
  /** Read with a key, on a computer that can keep one. */
  const keyed = $derived(!locked && account.source.method !== 'signin' && (!!account.credentials || !!account.keys));
  const keyable = $derived(keyed && store.keys.available);
  const kept = $derived(account.keys?.[provider(account.provider).credentials[0]?.slot]);
  const was = $derived(Object.values(account.keys ?? {}).find((key) => key.variable && !key.removed)?.variable);
  /** The key works, and is only in a variable. */
  const byVariable = $derived(keyable && !!store.keys.keyStore && account.source.method === 'env' && !!account.credentials && !needsKey(account));
  const replaceable = $derived(keepsKey(profile) && account.state !== 'key-locked');
  const from = $derived(`${sourceText(account)}${kept?.since && account.state !== 'key-missing' ? `, since ${sinceText(kept.since)}` : ''}${keyable ? '.' : ''}`);
  const open = (next: 'paste' | 'remove') => { uncopied = null; panel = next; };
  async function shut() { panel = null; await tick(); root?.querySelector<HTMLElement>('.keys button, .problem button')?.focus(); }
  /** From the variable into the key store. When the provider refuses that key, the field for a new one opens instead. */
  async function copy() {
    if (copying || store.actionBusy) return;
    copying = true; uncopied = null;
    const stop = await store.keys.copyKeys(account);
    copying = false;
    if (stop && stop.fail !== 'refused') uncopied = stop;
    if (aboutKey(stop)) panel = 'paste';
  }
  let renameError = $state('');
  async function rename(event: SubmitEvent) {
    event.preventDefault();
    renameError = '';
    if (!locked && await store.rename(account.id, name, (text) => { renameError = text; })) naming = false;
  }
  const install = async () => { busy = true; if (await store.install(account.id)) onCollectorChange?.(); busy = false; };
  const trend = $derived(look.trends ? cardTrend(account, provider(account.provider).category === 'coding', look.percent, store.tabs[account.provider]) ?? moneyTrends(account)[0] : null);
</script>

{#snippet command(label: string, value: string)}
  <p>{label}</p><code>{value}</code><TextLink onclick={() => store.copy(value)}>Copy {label}</TextLink>
{/snippet}

<div class="detail" class:wide bind:this={root}>
  {#if panel === 'remove' && keyable}<KeyPanel {account} {store} mode="remove" done={() => void shut()} />{/if}
  {#if account.state === 'newer'}<strong>{nameOf(account)}</strong><Status {account} />{:else}
  {#if head}<div class="head"><Mark id={account.provider} size={36} tile /><div>{#if locked}<strong>{provider(account.provider).name} · {nameOf(account)}</strong>{:else}<strong><TextLink variant="quiet" icon={PencilSimpleIcon} iconSize={14} class="rename" data-ui-tip="Rename" aria-label={`Rename ${nameOf(account)}`} onclick={() => { name = profile?.label ?? ''; renameError = ''; naming = !naming; }}>{provider(account.provider).name} · {nameOf(account)}</TextLink></strong>{/if}<p>{[account.tag && 'Default sign-in', account.who, account.plan].filter(Boolean).join(' · ') || 'No plan reported'}{#if account.alsoIn}<span class="also"><AlsoIn ids={account.alsoIn} /></span>{/if}</p></div><Status {account} /></div>
    {#if naming && !locked}<form onsubmit={rename}><TextField label="Account name" bind:value={name} maxlength={80} placeholder={account.who ?? provider(account.provider).name} hint={account.who ? 'Leave it empty to show the email.' : 'Shown wherever this account appears.'} />{#if renameError}<small class="t-bad" role="alert">{renameError}</small>{/if}<span><Button size="sm" variant="primary" type="submit" disabled={store.actionBusy}>Save</Button><Button size="sm" onclick={() => { naming = false; }}>Cancel</Button></span></form>{/if}{/if}
  <Problem {account} paste={keyable && panel !== 'paste' ? () => open('paste') : undefined} retry={readonly || store.readonly ? undefined : (id) => void store.retry(id)} />
  <!-- It stays when the computer turns out to have no place for keys: only this form says so. -->
  {#if panel === 'paste' && keyed}<KeyPanel {account} {store} mode="paste" done={() => void shut()} />{/if}
  <div class="body"><div class="first"><Measures {account} percent={look.percent} resets={(label) => store.resets(account.id, label)} full />{#if trend}<TrendBlock {trend} name={`${provider(account.provider).name} ${nameOf(account)}`} open={() => { store.trendId = account.id; }} />{:else if look.trends && trendLater(account)}<p class="later">{trendLater(account)}</p>{/if}</div>
    <dl>
      {#if account.banked}<div><dt>Banked</dt><dd><TextLink onclick={() => store.resets(account.id)}>{bankedText(account)}</TextLink>{account.bankedUntil ? `, next expires ${account.bankedUntil}` : ''}</dd></div>{/if}
      <div><dt>Read from</dt><dd><Text text={from} />
        {#if keyable}
          {#if was}<p class="more"><Text text={was.same ? `Subset no longer needs \`${was.name}\`. You can remove that variable.` : `\`${was.name}\` now holds a different key. Subset uses the one in ${words.short}.`} /></p>
          {:else if byVariable}<p class="more">This works only while the variable is set. A key in {words.short} stays.</p>{/if}
        {/if}
        {#if uncopied && keyed}<div class="more"><KeyNote fail={uncopied.fail} text={stopText(provider(account.provider), uncopied, words)} /></div>{/if}
        {#if keyable}
          {#if !panel && (byVariable || was && !was.same || replaceable)}<span class="do keys">
            {#if byVariable}<Button size="sm" aria-disabled={copying || store.actionBusy} onclick={() => void copy()}>{copying ? 'Copying…' : `Copy to ${words.short}`}</Button>
            {:else if was && !was.same}<Button size="sm" aria-disabled={copying || store.actionBusy} onclick={() => void copy()}>{copying ? 'Copying…' : 'Use the variable’s key'}</Button>{/if}
            {#if replaceable}{#if !needsKey(account)}<Button size="sm" onclick={() => open('paste')}>Replace key</Button>{/if}<Button size="sm" onclick={() => open('remove')}>Remove key</Button>{/if}
          </span>{/if}
        {/if}</dd></div>
      {#if account.scope}<div><dt>{provider(account.provider).scopeField?.label ?? 'ID'}</dt><dd>{account.scope}</dd></div>{/if}
      <div><dt>Last read</dt><dd class:stale={stale(account)}>{readAt(account) === null ? 'Not read yet' : exact(readAt(account)!)}</dd></div>
      {#if collector}<div><dt>Collector</dt><dd>{collectorHint(account, store.visible)}
        {#if collector.chained}{' '}The previous status line still runs.{/if}
        {#if !locked && changeable}<span class="do"><Button size="sm" variant={collector.state === 'installed' ? 'secondary' : 'primary'} disabled={busy || store.actionBusy} onclick={() => void install()}>{busy ? 'Working…' : collector.state === 'installed' ? 'Uninstall' : 'Install collector'}</Button></span>{/if}
      </dd></div>{/if}
      {#if profile && !locked}
        {#if profile.claudeLaunchCommand || profile.factoryLaunchCommand}<div><dt>Launch</dt><dd>{@render command('launch command', profile.claudeLaunchCommand ?? profile.factoryLaunchCommand!)}</dd></div>{/if}
        {#if profile.collectCommand}<div><dt>Manual setup</dt><dd><details><summary>Show the steps</summary>
          {#if collector?.settingsFile || profile.claudeSettingsFile}<code>{collector?.settingsFile ?? profile.claudeSettingsFile}</code>{/if}
          {@render command('status line JSON', statusLineJson(profile.collectCommand))}
          {@render command('collector command', profile.collectCommand)}
          <p>To keep another status line, replace its path in this example before using it.</p>
          {@render command('wrapper script', wrapperScript(profile.collectCommand))}
        </details></dd></div>{/if}
      {/if}
      {#if account.nextReadAt}<div><dt>Next try</dt><dd>{upper(dayStamp(Date.parse(account.nextReadAt)))}, not sooner. Refresh doesn’t change that.</dd></div>{/if}
      {#if account.sameAs}<div><dt>Same account</dt><dd>Also connected as {account.sameAs}. Totals count it once.</dd></div>{/if}
      {#if unavailableText(account.provider, [account])}<div><dt>Not offered</dt><dd>{unavailableText(account.provider, [account])}</dd></div>{/if}
    </dl></div>

  {/if}
</div>

<style>
  .stale { color: var(--ui-usage-warn-text); }
  code { display: block; font-family: var(--ui-usage-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  dd p, .later { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  summary { width: fit-content; cursor: pointer; border-radius: var(--ui-radius-control); } summary:focus-visible { outline: none; box-shadow: var(--ui-focus-ring); }
  dd p { margin-top: var(--ui-space-2); }
  .detail { display: grid; grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; gap: var(--ui-space-4); }
  .head > :global(.wrap) { max-width: 50%; } .head { display: flex; align-items: center; gap: var(--ui-space-3); } .head div { flex: 1; min-width: 0; } .head p, dt { color: var(--ui-color-text-muted); font-size: var(--ui-font-size-sm); }
  .body { display: grid; gap: var(--ui-space-5); } .wide .body { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); } .wide .first > :global(.measures) { grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: var(--ui-space-4) var(--ui-space-8); }
  .first { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-4); align-content: start; }
  dl { display: grid; gap: var(--ui-space-2); align-content: start; } dl div { display: grid; grid-template-columns: 7rem minmax(0, 1fr); gap: var(--ui-space-2); font-size: var(--ui-font-size-sm); } dd { min-width: 0; overflow-wrap: break-word; }
  strong :global(.rename) { white-space: normal; } strong :global(.rename svg) { color: var(--ui-color-text-muted); } .also { display: inline-flex; gap: .25rem; margin-left: .375rem; vertical-align: -2px; } form { display: grid; gap: var(--ui-space-2); } form > span { display: flex; gap: var(--ui-space-2); } .do { display: block; margin-top: var(--ui-space-2); }
  dd .more { margin-top: var(--ui-space-1); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-secondary); } .do.keys { display: flex; flex-wrap: wrap; gap: var(--ui-space-2); }  @media (max-width: 30rem) { .head { flex-wrap: wrap; } .head > :global(.wrap) { flex-basis: 100%; max-width: none; } }
  @container (max-width: 760px) { .wide .body { grid-template-columns: 1fr; } }
</style>
