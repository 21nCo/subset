import type { CheckResult } from './client.js';
import { DashboardError } from './client.js';
import { keyNeed, keyWord, type Provider } from './model.js';
import type { PlaceWords } from './place.js';

/** Why a key was not taken. The first two are about the key, `id` is about the ID beside it. With the others the key stays usable. */
export type KeyFail = 'refused' | 'narrow' | 'id' | 'offline' | 'locked' | 'denied' | 'unsaved' | 'nowhere' | 'other';
export interface KeyStop {
  fail: KeyFail;
  /** The field it is about, when that is not the first one. */
  slot?: string;
  /** Nobody asked the provider, so nothing may say that the key works. */
  unchecked?: boolean;
  /** The sentence to show instead of the one for `fail`. */
  text?: string;
}
export const aboutKey = (stop?: KeyStop | null) => stop?.fail === 'refused' || stop?.fail === 'narrow';

const list = (words: string[], last: 'and' | 'or') => words.length > 1 ? `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}` : words[0] ?? '';
const READS: Record<string, string> = { quota: 'quota', credit: 'credits', spend: 'spend', budget: 'budget', entitlement: 'the plan' };
/** What a check found, in words. Empty when it found nothing yet. */
export const readsText = (gives: string[]) => list(Object.keys(READS).filter((name) => gives.includes(name)).map((name) => READS[name]), 'and');

const OFFLINE = new Set(['provider_down', 'timeout', 'rate_limited']);
/** What the provider's answer to a key means, or null when the key was taken. The service decides by the same rules what it saves. */
export function checkStop(check: CheckResult | null | undefined): KeyStop | null {
  if (!check || !Array.isArray(check.gives) || !Array.isArray(check.errors)) return { fail: 'other' };
  if (check.errors.some(({ code }) => code === 'key_store_unavailable')) return { fail: 'nowhere', unchecked: true };
  const kinds = new Set(check.errors.map((error) => error.kind as string | undefined));
  const refused = check.errors.find(({ kind }) => kind === 'key_rejected' || kind === 'missing_key');
  if (refused && Object.hasOwn(CODES, refused.code)) return { fail: CODES[refused.code], unchecked: true };
  // Vercel AI Gateway asks with two keys. Its errors about the second one begin in this way.
  if (refused) return { fail: 'refused', ...(refused.message?.startsWith('Vercel refused this token') ? { slot: 'team' } : {}) };
  if (!check.gives.length && (kinds.has('no_permission') || kinds.has('plan_required'))) return { fail: 'narrow' };
  if (!check.gives.length && kinds.has('wrong_scope')) return { fail: 'id' };
  if (['ok', 'partial', 'blocked'].includes(check.state)) return null;
  if ([...kinds].some((kind) => kind && OFFLINE.has(kind))) return { fail: 'offline' };
  return { fail: check.state === 'unauthorized' ? 'refused' : check.state === 'unsupported' ? 'narrow' : 'other' };
}

const CODES: Record<string, KeyFail> = {
  key_store_locked: 'locked', key_store_refused: 'denied', key_store_failed: 'unsaved', key_store_unavailable: 'nowhere',
};
/** A request that failed. Only the service's own sentences are passed on. */
export function causeStop(cause: unknown, unchecked = false): KeyStop {
  if (!(cause instanceof DashboardError)) return { fail: 'other', unchecked };
  const fail = CODES[cause.code ?? ''];
  return fail ? { fail, unchecked } : { fail: 'other', unchecked, text: cause.message };
}

export function stopText(item: Provider, stop: KeyStop, words: PlaceWords): string {
  if (stop.text) return stop.text;
  // The optional second key belongs to another service, with a word of its own.
  const { second } = keyNeed(item.id);
  const own = stop.slot && second ? second : { from: item.name, word: keyWord(item.id) };
  const { from, word } = own;
  const nouns = { quota: 'quotas', credit: 'credits', spend: 'spend', cap: 'budgets', plan: '' };
  const reads = list(item.supports.filter((measure) => item.needs[measure] !== 'Not yet' && !(measure === 'cap' && second))
    .map((measure) => nouns[measure]).filter(Boolean), 'or') || 'usage';
  const unsaved = stop.unchecked ? `Your ${word} isn’t saved yet` : `Your ${word} works, but it isn’t saved yet`;
  return {
    refused: `${from} doesn’t accept this ${word}. Copy it again, or make a new one.`,
    narrow: `${from} accepts this ${word}, but it can’t read ${reads}. Paste ${keyNeed(item.id).need}`,
    id: `${from} doesn’t know this ID, or it doesn’t belong to this ${word}. Check it.`,
    offline: `There was no answer from ${from}, so your ${word} couldn’t be checked. Check your internet connection, wait a minute and try again. It is still in the field.`,
    locked: `${unsaved}: ${words.store} is locked, or a window of ${words.computer} is still waiting for you. Answer or close that window, try again, and enter ${words.password} when it asks.`,
    denied: `${unsaved}: ${words.computer} didn’t let Subset use ${words.short}, or couldn’t ask you. Try again at ${words.computer}, and choose Allow when it asks.`,
    unsaved: `${unsaved}. ${words.store[0].toUpperCase()}${words.store.slice(1)} may be locked, ${words.password} may have been wrong, or access wasn’t allowed. Unlock it and try again.`,
    nowhere: 'This computer has no safe place where Subset can keep a key.',
    other: `Subset couldn’t check your ${word}. It is still in the field. Try again.`,
  }[stop.fail];
}
