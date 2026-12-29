<!-- An account's one main figure for Home, with its state when it isn't fine. The provider page has everything else. -->
<script lang="ts">
  import Meter from './Meter.svelte'; import Status from './Status.svelte'; import Trace from './Trace.svelte'; import { dayText, starts } from './graphs.js';
  import { about, aged, amount, balance, capValue, creditEnd, endTone, gap, inTime, lasts, mainCap, mainCredit, measuresLeftText, stamp, MEASURES, provider, share, tone, unread, usd, type GraphDay, type Account, type Measure, type Tone, type Unit } from './model.js';
  let { account, percent = 'used', trends = true }: { account: Account; percent?: 'used' | 'left'; trends?: boolean } = $props();
  interface Main { figure?: { asOf?: string | null; worked?: boolean }; value: string; label: string; tone?: Tone; note?: string; noteTone?: Tone; dim?: boolean; /** What is drawn under the figure: a share used, a balance over eight days, or spend a day. */ meter?: number; past?: Array<number | null>; unit?: Unit; days?: GraphDay[]; bars?: boolean; }
  /** What presses most, else the figure this kind of provider is about: a quota for coding passes, a balance, or spend. */
  const main = $derived.by((): Main | null => {
    if (unread(account)) return null;
    const window = account.quota?.length ? account.quota.reduce((a, b) => b.used > a.used ? b : a) : null; const credit = mainCredit(account); const cap = mainCap(account); const full = cap ? cap.left !== undefined && cap.left <= 0 ? 100 : share(cap) ?? 0 : 0;
    const quota = (): Main => ({ meter: window!.used, value: `${percent === 'used' ? window!.used : 100 - window!.used}%`, label: `${window!.label} ${percent}`, tone: window!.used >= 85 ? tone(window!.used) : undefined, note: window!.resetsInH === null ? undefined : `Resets in ${inTime(window!.resetsInH / 24)}` });
    if (credit && credit.amount < 0) return { figure: credit, value: balance(credit), label: credit.label, tone: 'bad', past: credit.past, days: credit.days, unit: credit.unit };
    if (window && window.used >= 85) return quota();
    if (cap && full >= 85) return { figure: cap, meter: full, value: capValue(cap, percent), label: `${cap.label}${full < 100 ? ` ${percent}` : ''}`, tone: 'bad', note: cap.resets ? `Resets ${cap.resets}` : undefined };
    if (window && provider(account.provider).category === 'coding') return quota();
    if (credit) { const days = lasts(account); const ends = days ?? credit.expiresInD; return { figure: credit, past: credit.past, days: credit.days, unit: credit.unit, value: balance(credit), label: credit.label, note: days !== null ? `${about(days)} left, estimate` : creditEnd(credit) || undefined, noteTone: ends !== undefined && ends <= 10 ? endTone(ends) : undefined }; }
    if (account.spend) {
      const { amount, from, to, label, past, days, estimate } = account.spend;
      const first = days?.find((day) => day.amount !== null);
      const byDay = trends && first ? `By day, ${first.basis} · ${first.timeZone}` : '';
      const ranges = trends ? days?.filter((day) => day.fromDate && day.amount !== null).map((day) => dayText(day)).join('. ') : '';
      const today = trends && days?.find((day) => day.today && day.amount !== null && !day.fromDate);
      return { figure: account.spend, value: usd(amount), label: from && to ? 'Spent this period' : label, past, days, bars: true,
        note: [estimate && 'Estimate', (!from || !to) && 'No period given', byDay, ranges, today && (today.amount === 0 ? dayText(today) : 'Today so far')].filter(Boolean).join(' · ') };
    }
    for (const measure of ['credit', 'spend', 'quota', 'cap', 'plan'] as Measure[]) { const why = gap(account, measure); if (why) return { value: why.short, label: MEASURES[measure], dim: true }; }
    if (window) return quota(); const item = account.includes?.find((entry) => entry.left !== undefined); if (item) return { figure: item, meter: item.included ? (item.included - item.left!) / item.included * 100 : undefined, value: `${amount(percent === 'left' || item.included === undefined ? item.left! : item.included - item.left!, item.unit)} ${item.included === undefined ? 'left' : percent}`, label: item.label };
    return account.plan ? { value: account.plan, label: 'Plan' } : null;
  });
</script>

<span class="brief" class:old={aged(account)}>
  {#if main}<b class={main.tone ? `t-${main.tone} hot` : ''} class:dim={main.dim}>{main.value}</b>{#if main.meter !== undefined}<span class="draw"><Meter value={main.meter} height={8} {percent} label={main.label} /></span>{:else if trends && main.past && main.days}<span class="draw" class:waiting={!!starts(main.past, !!main.bars)}><Trace bars={main.bars} days={main.days} past={main.past} unit={main.unit} height={24} label={`${main.label}, last eight days`} /></span>{/if}<span class="label">{main.label}</span>{#if main.note}<small class={main.noteTone ? `t-${main.noteTone} hot` : ''}>{main.note}</small>{/if}{/if}
  {#if main?.figure?.worked}<small>Worked out by Subset</small>{/if}
  {#if main?.figure?.asOf && main.figure.asOf !== account.observedAt}<small>As of {stamp(Date.parse(main.figure.asOf))}</small>{/if}
  {#if account.measuresLeftOut}<small>{measuresLeftText(account)}</small>{/if}
  {#if account.state !== 'ok' || account.stale}<span class="state"><Status {account} why /></span>{/if}
</span>

<style>
  .draw.waiting { height: auto; min-height: 1.625rem; } .brief { overflow-wrap: anywhere; display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; font-size: var(--ui-font-size-sm); } .old { color: var(--ui-color-text-secondary); }
  b { font-size: 1.375rem; line-height: 1.3; letter-spacing: -.01em; } .dim { font-size: var(--ui-font-size-md); line-height: 1.8; font-weight: var(--ui-font-weight-regular); letter-spacing: 0; color: var(--ui-color-text-muted); }
  .draw { display: flex; flex-direction: column; justify-content: flex-end; height: 1.625rem; margin: .125rem 0 .375rem; } .label { color: var(--ui-color-text-secondary); } small { font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); } .hot { color: var(--tone-text); } .state :global(*) { white-space: normal; } .state:not(:first-child) { margin-top: var(--ui-space-2); }
  /* Small bar styles take less room than a bar: dots and ticks close up, and a ring stands beside the figure. */ .brief .draw:has(> :global(.dots)), .brief .draw:has(> :global(.ticks)) { height: auto; margin-top: .25rem; } .brief:has(> .draw > :global(.ring)) { grid-template-columns: auto minmax(0, 1fr); } .brief:has(> .draw > :global(.ring)) > :not(b, .draw) { grid-column: 1 / -1; } .draw:has(> :global(.ring)) { height: auto; justify-content: center; margin: 0 0 0 var(--ui-space-2); }
</style>
