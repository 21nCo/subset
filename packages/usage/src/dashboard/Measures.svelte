<!-- Every measure an account has, stacked. Measures a provider lacks are left out here and named once by the caller. -->
<script lang="ts">
  import MeasureNotes from './MeasureNotes.svelte';
  import TextLink from '@subset.dev/ui/components/TextLink.svelte'; import type { Snippet } from 'svelte'; import Meter from './Meter.svelte'; import { chosenBars } from './bars.js'; import ArrowCounterClockwiseIcon from 'phosphor-svelte/lib/ArrowCounterClockwiseIcon'; import Icon from '@subset.dev/ui/components/Icon.svelte'; import TrendUpIcon from 'phosphor-svelte/lib/TrendUpIcon'; import { compactDuration } from '../present.js';
  import { about, aged, clock, DAY, exact, provider, quotasIn, shortLabel, amount, daily, lasts, noEstimate, endTone, paceOf, balance, budgetLimit, capFull, endDay, capSub, capText, capValue, creditEnd, measureKind, measuresLeftText, missingText, MEASURES, share, spendText, tone, upper, usd, type Account, type Measure, percentText } from './model.js';
  let { account, percent = 'used', full = false, resets, chart, group, money = true }: { /** The tab whose limits show, on an account whose limits come in groups. */ group?: string; /** Off leaves out credits and extra usage where there are limits to show instead. */ money?: boolean; account: Account; percent?: 'used' | 'left'; full?: boolean; /** Opens when each quota starts again. */ resets?: (label: string) => void; /** The quota chart, between the quotas and the money. */ chart?: Snippet } = $props();
  const cut = <T,>(list: T[] | null | undefined, count: number) => full || account.state === 'blocked' ? list ?? [] : (list ?? []).slice(0, count);
  const quotas = $derived(full ? account.quota ?? [] : quotasIn(account, group)); const pass = $derived(!full && quotas.length > 0 && provider(account.provider).category === 'coding'); const rest = $derived(full || account.state === 'blocked' || money || !pass);
  const bars = chosenBars(); const pairs = $derived(!full && bars?.style === 'ring' && quotas.length > 0);
  /** The pace in as few words as it takes, where the figure stands beside it. */ const brief = (text: string) => text.replace('On pace · ', '').replace('Runs out', 'Out');
  /** A card says a reason that several measures share once. */
  const said = (entry: Account['missing'][number]) => account.missing.find((item) => item.note === entry.note) === entry;
  const more = $derived(full || account.state === 'blocked' || !rest ? 0 : (rest ? Math.max(0, (account.credits?.length ?? 0) - 2) + Math.max(0, (account.caps?.length ?? 0) - 2) : 0) + Math.max(0, (account.includes?.length ?? 0) - 1));
</script>

{#snippet missing(measure: Measure)}
  {#each account.missing.filter((entry) => measureKind(entry.measure) === measure) as entry}
    <div class="m"><span class="k">{MEASURES[measure]}</span><span class="v none">{missingText(entry)}</span>
      {#if entry.note && upper(entry.note) !== missingText(entry) && (full || said(entry))}<span class="n">{entry.note}</span>{/if}</div>
  {/each}
{/snippet}

<div class="measures" class:grow={pass} class:old={aged(account)}>
  {#if pairs}<div class="pairs">{#each quotas as window (window.label)}{@const pace = paceOf(window, percent)}<div class="pair"><span class="round"><Meter track value={window.used} {percent} label={`${window.label} quota`} /><b class={`t-${tone(window.used)}`} class:hot={window.used >= 85}>{percentText(percent === 'used' ? window.used : 100 - window.used)}</b></span>
      <div class="by"><span class="k">{shortLabel(window)}</span>{#if window.used >= 100}<span class="t-bad pace">Limit reached</span>{:else if pace}<span class={`pace t-${pace.tone ?? 'muted'}`} data-ui-tip={`${pace.text}. An estimate from the average since this limit started`}>{brief(pace.text)}</span>{/if}
        {#if window.resetsInH === null}<span data-ui-tip="Reset time not reported">No reset time</span>{:else}{@const time = compactDuration(window.resetsInH * 3_600_000)}{#snippet when()}<Icon icon={ArrowCounterClockwiseIcon} size={12} />{time}{/snippet}{#if resets}<TextLink aria-label={`Resets in ${time}`} data-ui-tip={`Resets ${exact(clock.now + window.resetsInH * DAY / 24)}`} onclick={() => resets(window.label)}>{@render when()}</TextLink>{:else}<span data-ui-tip={`Resets in ${time}`}>{@render when()}</span>{/if}{/if}</div></div>{/each}</div>{/if}
  {#each pairs ? [] : quotas as window (window.label)}{@const pace = paceOf(window, percent)}
    <div class="m"><span class="k">{full ? window.label : shortLabel(window)}</span><b class={`v t-${tone(window.used)}`} class:hot={window.used >= 85}>{percentText(percent === 'used' ? window.used : 100 - window.used)}<small>{percent}</small></b>
      <Meter track value={window.used} {percent} label={`${window.label} quota`} />
      <span class="meta">{#if window.used >= 100}<span class="t-bad pace">Limit reached</span>{:else if pace}<span class={`pace t-${pace.tone ?? 'muted'}`} data-ui-tip={`${pace.text}. An estimate from the average since this limit started`}>{#if pace.tone}<Icon icon={TrendUpIcon} size={13} weight="bold" />{/if}<span class:long={bars?.style === 'dots'}>{percent === 'left' ? pace.text.replace('On pace · ', 'Pace: ') : pace.text}</span>{#if bars?.style === 'dots'}<span class="short">{brief(pace.text)}</span>{/if}</span>{/if}
        {#if window.resetsInH === null}<span class="end">Reset time not reported</span>{:else if resets}<TextLink class="end" data-ui-tip={`Resets ${exact(clock.now + window.resetsInH * DAY / 24)}`} onclick={() => resets(window.label)}>Resets in {compactDuration(window.resetsInH * 3_600_000)}</TextLink>{:else}<span class="end">Resets in {compactDuration(window.resetsInH * 3_600_000)}</span>{/if}</span></div>
  {/each}{@render missing('quota')}{@render chart?.()}
  {#if rest}<div class="rest" class:low={pass}>
  {#each cut(account.credits, 2) as credit (credit.id ?? credit.label)}
    <div class="m"><span class="k">{credit.label}</span><b class="v" class:owed={credit.amount < 0}>{balance(credit)}</b>
      {#if full}{#if credit.expiresInD !== undefined}<span class={`n t-${endTone(credit.expiresInD)}`} class:urgent={credit.expiresInD <= 10}>{creditEnd(credit)}</span>{:else}<span class="n">No expiry reported</span>{/if}
        {#if credit === account.credits?.[0]}{#if lasts(account) !== null}<span class={`n t-${endTone(lasts(account)!)}`} class:urgent={lasts(account)! <= 10}>{about(lasts(account)!)} left, estimated at {usd(daily(account)!)} a day</span>{:else if noEstimate(account)}<span class="n">{noEstimate(account)}</span>{/if}{/if}
      {:else}{@const ends = credit === account.credits?.[0] ? lasts(account) : null}{#if ends !== null || credit.expiresInD !== undefined}<span class="meta">{#if ends !== null}<span class={`t-${endTone(ends)}`} class:urgent={ends <= 10} data-ui-tip={`Estimated at ${usd(daily(account)!)} a day`}>{about(ends)} left</span>{/if}{#if credit.expiresInD !== undefined}<span class={`end t-${endTone(credit.expiresInD)}`} class:urgent={credit.expiresInD <= 10}>{creditEnd(credit)}</span>{/if}</span>{/if}{/if}
      {#if full}<span class="n"><MeasureNotes {account} figure={credit} full /></span>{:else if credit.price}<span class="n">{credit.price}</span>{/if}</div>
  {/each}{@render missing('credit')}
  {#each account.spends ?? [] as spend (spend.id)}
    <div class="m total"><span class="k">{full || (account.spends?.length ?? 0) > 1 ? spend.label : 'Spend'}</span><b class="v">{usd(spend.amount)}</b><span class="n">{spendText(spend, full)}{#if full}<MeasureNotes {account} figure={spend} full />{/if}</span></div>
  {/each}{@render missing('spend')}
  {#each cut(account.caps, 2) as cap (cap.id ?? cap.label)}{@const used = share(cap)}
    <div class="m"><span class="k">{cap.label}</span><b class={used === null ? 'v' : `v t-${tone(used)}`} class:hot={used !== null && used >= 85} class:owed={cap.left !== undefined && cap.left <= 0}>{capValue(cap, percent)}{#if used !== null}<small>{percent} of {budgetLimit(cap.limit!)}</small>{/if}</b>
      {#if used !== null}<Meter track value={used} {percent} label={cap.label} />{/if}
      {#if full}<span class="n">{capSub(cap)}. {capFull(cap, account.provider)}<MeasureNotes {account} figure={cap} full /></span>
      {:else}{#if used === null}<span class="n">{cap.limit === undefined ? 'Limit not reported' : 'Used amount not reported'}</span>{/if}<span class="n">{used !== null ? `${usd(cap.used!)} used. ` : ''}{capText(cap)}</span>{/if}</div>
  {/each}{#if account.caps === null}<div class="m"><span class="k">Budget</span><span class="v none">None set</span></div>{/if}{@render missing('cap')}
  {#each cut(account.includes, 1) as item (item.id ?? item.label)}
    {@const gone = item.included !== undefined && item.left !== undefined ? item.included - item.left : undefined}
    {@const value = gone !== undefined && percent === 'used' ? gone : item.left ?? item.included}
    <div class="m"><span class="k">{item.label}</span><b class="v">{value === undefined ? 'Unknown' : amount(value, item.unit)}{#if item.left !== undefined}<small>{gone !== undefined ? `of ${item.unit === 'USD' ? budgetLimit(item.included!) : item.included!.toLocaleString('en-US')} ${percent}` : 'left'}</small>{/if}</b>
      {#if gone !== undefined && item.included && item.included > 0}<Meter track value={gone / item.included * 100} {percent} label={item.label} />{/if}
      <span class="n">{gone !== undefined ? `${percent === 'used' ? item.left! < 0 ? 'Used up' : `${amount(item.left!, item.unit)} left` : `${amount(gone, item.unit)} used`}. ` : ''}Included in the plan{item.renews ? `, renews ${item.renews}` : ''}{item.endsOn ? `, contract ends ${endDay(item.endsOn)}` : ''}{#if full}<MeasureNotes {account} figure={item} full />{/if}</span></div>
  {/each}{@render missing('plan')}
  </div>{/if}{#if account.measuresLeftOut}<span class="n">{measuresLeftText(account)}</span>{/if}{#if more}<span class="n">{more} more in the account’s details</span>{/if}
</div>

<style>
  .grow { flex: 1; } .measures { display: flex; flex-direction: column; gap: var(--card-gap, .75rem); min-width: 0; container-type: inline-size; } .rest { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--card-gap, .75rem); } .rest:empty { display: none; } /* On a coding pass the money sits at the foot of the card, as it does today. */ .low { margin-top: auto; } .k small { display: block; font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } .old { color: var(--ui-color-text-secondary); } .old :global(.meter) { opacity: .6; }
  .m { overflow-wrap: anywhere; display: grid; grid-template-columns: minmax(min-content, 1fr) auto; align-content: start; align-items: baseline; gap: .3125rem var(--ui-space-2); }
  .m > :global(.meter), .n { grid-column: 1 / -1; } .m .n + .n { margin-top: -.25rem; }
  .k { font-size: var(--card-label, var(--ui-font-size-sm)); color: var(--card-strong, var(--ui-color-text-secondary)); }
  .v { font-size: var(--card-figure, inherit); font-weight: var(--card-weight, var(--ui-font-weight-bold)); text-align: right; } .hot { color: var(--card-strong, var(--tone-text)); } .v:not(.hot) { color: var(--card-strong, inherit); } .total > .v { font-size: var(--card-total, inherit); line-height: 1.2; } .v.owed { color: var(--ui-color-danger-text); }
  .v small { white-space: normal; margin-left: .25rem; font-size: var(--card-unit, var(--ui-font-size-xs)); font-weight: var(--ui-font-weight-regular); color: var(--ui-color-text-muted); }
  /* Our own words beside a reason never break inside a word: the reason takes a second line. */ .m:has(> .none) > .k { overflow-wrap: normal; }
  .v.none { font-weight: var(--ui-font-weight-regular); font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); }
  .n { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  /* The small styles save the bar's row: they sit in the label's line, or beside the limit's two lines. */ .m:has(> :global(.at-inline)) { grid-template-columns: minmax(min-content, 1fr) auto auto; column-gap: var(--ui-space-2); } .m:has(> :global(.at-inline)) > .k { font-size: var(--ui-font-size-sm); white-space: normal; } .m > :global(.at-inline) { grid-area: 1 / 2; align-self: center; } .m:has(> :global(.at-inline)) > .v { grid-area: 1 / 3; min-width: 4.25rem; }
  .m:has(> :is(:global(.at-side), :global(.at-pairs))) { grid-template-columns: auto minmax(min-content, 1fr) auto; column-gap: var(--ui-space-3); row-gap: 0; } .m > :is(:global(.at-side), :global(.at-pairs)) { grid-area: 1 / 1 / span 2; align-self: center; --ring: 1.75rem; } .m:has(> :is(:global(.at-side), :global(.at-pairs))) > :is(.n, .meta) { grid-column: 2 / -1; } .m:has(> :is(:global(.at-side), :global(.at-pairs))) > .k { grid-area: 1 / 2; } .m:has(> :is(:global(.at-side), :global(.at-pairs))) > .v { grid-area: 1 / 3; }
  /* A limit alone in its row takes the whole row. */ .pairs { display: flex; flex-wrap: wrap; gap: .75rem var(--ui-space-3); } /* Wide enough for the longest time beside the ring; in a narrower card each limit has its own row. */ .pair { --card-label: var(--ui-font-size-sm); flex: 1 1 9.75rem; min-width: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: var(--ui-space-2); } .round { display: grid; place-items: center; } .round > :global(*) { grid-area: 1 / 1; } .round b { font-size: var(--ui-font-size-xs); font-weight: var(--ui-font-weight-bold); } .by { display: grid; justify-items: start; font-size: var(--ui-font-size-xs); line-height: 1.35; color: var(--ui-color-text-muted); } .by > * { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .by > .k { white-space: normal; } .by :global(svg) { vertical-align: -2px; margin-right: .25rem; }
  .meta { grid-column: 1 / -1; contain: inline-size; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 var(--ui-space-3); font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } .meta > * { white-space: nowrap; } .end, .meta > :global(.end) { flex: none; margin-left: auto; } .pace { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--tone-text); }
  .pace :global(svg) { vertical-align: -2px; margin-right: .25rem; } .urgent { color: var(--tone-text); font-weight: var(--ui-font-weight-medium); }
  /* Beside the dots there is less room: fewer words first, then a second line, so a time is never cut. */ .short { display: none; } @container (max-width: 18.5rem) { .long { display: none; } .short { display: inline; } }
</style>
