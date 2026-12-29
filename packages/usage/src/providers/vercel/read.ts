import { isDay, isTime } from '../../measures.js';
import { keyAdapter } from '../account.js';
import type { KeyAdapter, MissingMeasure, ReadPart, SpendDay } from '../types.js';
import { failed, record, teamSetup } from '../vercel-shared.js';
import { calls } from './calls.js';
import { info } from './info.js';

const timeZone = 'America/Los_Angeles';
const pacific = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const pacificOffset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
function utcMidnight(day: string): string {
  const utc = day + 'T00:00:00Z';
  // The offset at UTC midnight in Los Angeles still applies at that date's local midnight.
  const offset = pacificOffset.formatToParts(new Date(utc)).find(({ type }) => type === 'timeZoneName')!.value;
  return new Date(day + 'T00:00:00' + offset.slice(3)).toISOString();
}
const dayOf = (value: string) => isDay(value) ? value : pacific.format(Date.parse(value));

// Align decimal places before adding, including sub-cent amounts written in exponent form.
function cost(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value);
  if (text.length > 64 || !Number.isFinite(Number(text))) return null;
  const match = /^(-?\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return null;
  const fraction = match[2] ?? '';
  const scale = fraction.length - Number(match[3] ?? 0);
  if (scale < -308 || scale > 324) return null;
  return { units: BigInt(match[1] + fraction), scale };
}

class Period {
  readonly days = new Map<string, bigint>();
  otherCurrency = false;
  scale = 0;
  start: string;
  end: string;

  constructor(start: string, end: string) {
    this.start = start;
    this.end = end;
  }

  add(day: string, { units, scale }: NonNullable<ReturnType<typeof cost>>) {
    if (scale > this.scale) {
      const factor = 10n ** BigInt(scale - this.scale);
      for (const [date, sum] of this.days) this.days.set(date, sum * factor);
      this.scale = scale;
    }
    this.days.set(day, (this.days.get(day) ?? 0n) + units * 10n ** BigInt(this.scale - scale));
  }

  dollars(sum: bigint) {
    return Number(`${sum}e-${this.scale}`);
  }
}

function invalid() {
  return { parts: [failed('charges', { ok: false, kind: 'bad_answer', status: 200, retryAfterMs: null, code: null })] };
}

const read: KeyAdapter['read'] = async (account, ctx) => {
  const skipped = teamSetup('charges', account, ctx);
  if (skipped) return { parts: [skipped] };
  const to = pacific.format(ctx.now());
  const from = new Date(Date.parse(to) - 62 * 86_400_000).toISOString().slice(0, 10);
  let seen = false;
  let broken = false;
  let latest: Period | undefined;

  function onLine(value: unknown) {
    if (broken) return;
    seen = true;
    const row = record(value);
    const { BillingPeriodStart: start, BillingPeriodEnd: end, ChargePeriodStart: charge,
      BillingCurrency: currency, BilledCost } = row ?? {};
    const amount = cost(BilledCost);
    if (!isTime(start) || !isTime(end) || !isTime(charge) || Date.parse(start) >= Date.parse(end)
      || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || !amount) {
      broken = true;
      return;
    }
    const first = dayOf(start);
    if (first < from || first >= to || (latest && Date.parse(start) < Date.parse(latest.start))) return;
    if (!latest || Date.parse(start) > Date.parse(latest.start)) latest = new Period(start, end);
    const day = dayOf(charge);
    if (Date.parse(end) !== Date.parse(latest.end) || day < first || day >= dayOf(end) || day >= to) {
      broken = true;
      return;
    }
    if (currency !== 'USD') latest.otherCurrency = true;
    else latest.add(day, amount);
  }

  // A later line or the transport can invalidate every amount already received.
  const answer = await ctx.request('charges', { query: { from: utcMidnight(from), to: utcMidnight(to) }, onLine });
  if (!answer.ok) return { parts: [failed('charges', answer)] };
  if (broken || answer.json !== null) return invalid();
  const missing: MissingMeasure[] = [
    { measure: 'credit', reason: 'not_offered' }, { measure: 'budget', reason: 'not_offered' },
  ];
  const part: ReadPart = { callId: 'charges', measures: [], missing };
  if (!latest || latest.otherCurrency) {
    missing.push(!seen ? { measure: 'spend', reason: 'no_figure', note: 'no charges yet' }
      : { measure: 'spend', reason: latest ? 'other_currency' : 'unknown' });
    return { parts: [part] };
  }

  const spendDays: SpendDay[] = [];
  let sum = 0n;
  let through = '';
  for (const [date, units] of [...latest.days].sort(([a], [b]) => a.localeCompare(b))) {
    sum += units;
    through = date;
    spendDays.push({ measureId: 'spend', date, amount: units < 0n ? null : latest.dollars(units), currency: 'USD', timeZone, basis: 'reported' });
  }
  const amount = latest.dollars(sum);
  if (!Number.isFinite(amount)) return invalid();
  if (amount < 0) {
    missing.push({ measure: 'spend', reason: 'no_figure', note: 'billing period has a net credit' });
    return { parts: [part], spendDays };
  }
  part.measures.push({ type: 'spend', id: 'spend', label: 'Billed', basis: 'provider-reported', unit: 'USD', amount,
    periodStart: latest.start, periodEnd: latest.end, note: `through ${through} Los Angeles time` });
  return { parts: [part], spendDays };
};

export const adapter = keyAdapter(info, calls, 360 * 60_000, read);
