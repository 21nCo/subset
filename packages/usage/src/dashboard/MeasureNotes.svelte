<!-- These details stay with their whole, in both the card and the comparison table. -->
<script lang="ts">
  import type { Measure } from '../measures.js';
  import { amount, balance, basisText, stamp, upper, type Account, type Cap, type Credit, type PlanAmount, type Spend } from './model.js';
  let { account, figure, full = false }: { account: Account; /** Everything the provider said, for the account's own window. */ full?: boolean; figure: Credit | Spend | Cap | PlanAmount } = $props();
  const details = (item: typeof figure | Measure, spend = false) => [
    (full || item.basis === 'calculated') && !(spend && item.basis === 'calculated') && basisText(item),
    !spend && item.note && upper(item.note),
    !spend && item.asOf && item.asOf !== account.observedAt && `As of ${stamp(Date.parse(item.asOf))}`,
  ].filter(Boolean).join(' · ');
  const note = $derived(details(figure, 'periodStart' in figure));
  function value(part: Measure) {
    if (part.type === 'credit') return balance(part);
    if (part.type === 'spend') return amount(part.amount, part.unit);
    const included = part.type === 'budget' ? part.limit : part.included;
    return [included !== null && amount(included, part.unit),
      part.type === 'budget' && part.used !== null && `${amount(part.used, part.unit)} used`,
      part.remaining !== null && `${amount(part.remaining, part.unit)} left`].filter(Boolean).join(' · ');
  }
</script>

{#if note}<small>{note}</small>{/if}
{#each figure.parts ?? [] as part (part.id)}
  <small class="part">{[part.label, value(part), details(part)].filter(Boolean).join(' · ')}</small>
{/each}

<style>
  small { display: block; overflow-wrap: anywhere; font-size: var(--ui-font-size-xs); color: var(--ui-color-text-muted); }
  .part { margin-inline-start: var(--ui-space-2); }
</style>
