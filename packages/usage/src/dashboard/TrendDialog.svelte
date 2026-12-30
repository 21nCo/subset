<!-- An account's trend, large: its limits in the range you choose, then its balance and its spend by day. The range starts at 48 hours each time. -->
<script lang="ts">
  import Dialog from '@subset.dev/ui/components/Dialog.svelte'; import Select from '@subset.dev/ui/components/Select.svelte'; import Mark from './Mark.svelte'; import TrendBlock from './TrendBlock.svelte'; import { graphNote } from './graphs.js'; import { nameOf, provider, type Account } from './model.js'; import { moneyTrends, DEFAULT_TREND_RANGE, quotaTrend, TREND_RANGES, type TrendRangeId } from './trend.js'; import type { UsageStore } from './store.svelte.js';
  let { account: whole, store }: { account: Account; store: UsageStore } = $props();
  const account = $derived(store.detailId === whole.id ? whole : store.onCard(whole)); const look = $derived(store.lookOf(provider(account.provider).category)); let range = $state<TrendRangeId>(DEFAULT_TREND_RANGE);
  const name = $derived(`${provider(account.provider).name} ${nameOf(account)}`); const quota = $derived(quotaTrend(account, range, look.percent, store.tabs[account.provider])); const hasQuota = $derived(account.quota?.some((window) => window.past)); const money = $derived(moneyTrends(account)); const severalSpends = $derived(money.filter((trend) => trend.kind === 'bars').length > 1); const note = $derived(graphNote([account], false));
</script>

<Dialog title={`${nameOf(account)} trend`} width="55rem" open onclose={() => { store.trendId = null; }}>{#snippet lead()}<Mark id={account.provider} size={30} tile />{/snippet}
  <div class="all">{#if hasQuota}<div class="range"><Select label="Range" options={TREND_RANGES.map((item) => ({ value: item.id, label: item.label }))} bind:value={range} /></div>{#if quota}<TrendBlock trend={quota} {name} height={280} />{:else}<p>A trend needs three readings across at least 30 minutes of this range.</p>{/if}{/if}
    {#each money as trend, index (index)}<TrendBlock {trend} {name} notes showSpendName={severalSpends} height={hasQuota || money.length > 1 ? 180 : 280} />{/each}{#if note}<p>{note}</p>{/if}</div></Dialog>

<style>
  .all { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ui-space-5); } .range { justify-self: start; max-width: 100%; } p { font-size: var(--ui-font-size-sm); color: var(--ui-color-text-muted); }
</style>
