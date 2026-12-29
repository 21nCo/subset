import { credentialEnvAllowed, type UsageAccount } from '../index.js';
import { cleanLabel, missingMakesPartial } from '../measures.js';
import { usesScope, validScope } from './request.js';
import type { DeclaredCall, ErrorKind, KeyAccount, KeyAdapter, ProviderInfo, ReadPart, ReadResult, SpendDay } from './types.js';

export const notBuilt = async (): Promise<ReadResult> => ({
  parts: [{ callId: '', measures: [], error: { kind: 'newer_version', message: 'This reader is not built yet.', retryAfterMs: null } }],
});

export function keyAdapter(info: ProviderInfo, calls: readonly DeclaredCall[], minIntervalMs: number, read: KeyAdapter['read']): KeyAdapter {
  return {
    kind: 'key', info, calls, minIntervalMs, read,
    parseAccount(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const { id, label, provider, credentials, scope } = value as KeyAccount;
      if (provider !== info.id || typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)
        || typeof label !== 'string' || label !== cleanLabel(label)
        || !credentials || typeof credentials !== 'object' || Array.isArray(credentials)
        || Object.keys(credentials).some((key) => !info.credentials.some(({ slot }) => slot === key))
        || info.credentials.some(({ slot, required }) => (required || Object.hasOwn(credentials, slot))
          && (!Object.hasOwn(credentials, slot) || !credentialEnvAllowed(provider, credentials[slot], slot)))
        || (scope === undefined ? info.scopeField?.required : !validScope(info, scope))) return null;
      return { id, label, provider, credentials: { ...credentials }, ...(scope === undefined ? {} : { scope }) };
    },
    sourceKey: ({ credentials, scope }) => JSON.stringify([info.id, ...info.credentials.map(({ slot }) => credentials[slot]), scope ?? info.scopeField?.whenEmpty]),
  };
}

/** Only the host sees the per-call values, scheduling hints and identity. */
export interface ReadAccount extends UsageAccount {
  parts: ReadPart[];
  failures: NonNullable<ReadPart['error']>[];
  rejectedSlots: string[];
  identity?: string;
  spendDays?: SpendDay[];
}

function failureState(kind: ErrorKind) {
  if (kind === 'key_rejected' || kind === 'missing_key' || kind === 'no_permission') return 'unauthorized';
  if (kind === 'plan_required' || kind === 'newer_version') return 'unsupported';
  return 'unavailable';
}

export function buildAccount(adapter: KeyAdapter, account: KeyAccount, result: ReadResult, at: number, previous?: ReadAccount): ReadAccount {
  const { info, calls } = adapter;
  const time = new Date(at).toISOString();
  const failures: ReadAccount['failures'] = [];
  const errors: UsageAccount['errors'] = [];
  const rejectedSlots = new Set<string>();
  let refused = false;
  let fresh = result.plan != null;
  if (result.identity && previous?.identity && result.identity !== previous.identity) previous = undefined;

  const optional = new Set(info.credentials.filter((field) => !field.required).map((field) => field.slot));
  const byId = new Map(calls.map((call) => [call.id, call]));
  if (result.parts.some(({ error, callId }) => error?.kind === 'missing_key'
    && !optional.has(byId.get(callId)?.keySlot ?? ''))) previous = undefined;
  const parts = result.parts.map((part): ReadPart => {
    const { callId, error, missing = [] } = part;
    // Readers mark expected omissions explicitly. No old figure survives a successful omission.
    const expected = (error?.kind === 'no_permission' || error?.kind === 'plan_required')
      && missing.length && !missingMakesPartial(missing);
    if (!error || expected) {
      if (!part.skipped && (part.measures.length || part.windows?.length || part.blocked || !missing.length ||
        missing.some(({ reason }) => !['needs_scope', 'needs_second_key', 'not_offered'].includes(reason)))) fresh = true;
      return { ...part, error: undefined };
    }
    const call = byId.get(callId);
    const slot = call?.keySlot;
    const secondary = slot !== undefined && optional.has(slot);
    if (error.kind === 'wrong_scope' && call && usesScope(call) && account.scope === undefined
      && info.scopeField && !info.scopeField.required && !info.scopeField.whenEmpty) {
      return { callId, measures: [], missing: missing.map(({ measure }) => ({ measure, reason: 'needs_scope' })) };
    }
    if (secondary && error.kind === 'missing_key') {
      return { callId, measures: [], missing: missing.map(({ measure }) => ({ measure, reason: 'needs_second_key' })) };
    }
    const rejected = error.kind === 'key_rejected';
    const message = rejected && !error.message.includes('and restart Subset')
      ? error.message + ' Check the key and restart Subset.' : error.message;
    errors.push({ code: error.kind, kind: error.kind, message });
    if (secondary && rejected) rejectedSlots.add(slot);
    else {
      failures.push(error);
      if (rejected || error.kind === 'missing_key') refused = true;
    }
    const old = previous?.parts?.find((item) => item.callId === callId);
    if (old && !(secondary && rejected) && error.kind !== 'missing_key' && (old.measures.length || old.windows?.length)) {
      const at = previous?.observedAt;
      return { ...old, measures: old.measures.map((m) => ({ ...m, asOf: m.asOf ?? at ?? null })),
        windows: at ? old.windows?.map((window) => ({ ...window, asOf: window.asOf ?? at })) : old.windows };
    }
    return { callId, measures: [], missing: missing.map((m) => ({ ...m, reason: 'failed' })) };
  });

  const measures = parts.flatMap((part) => part.measures);
  const visible = measures.slice(0, 30);
  // An omitted parent cannot be referenced by a visible measure.
  const visibleIds = new Set(visible.map((measure) => measure.id));
  const windows = parts.flatMap((part) => part.windows ?? []);
  const missing = parts.flatMap((part) => part.missing ?? []);
  const observedAt = fresh ? time : (measures.length || windows.length) ? previous?.observedAt ?? null : null;
  const state = refused ? 'unauthorized' : parts.some((part) => part.blocked) ? 'blocked'
    : !observedAt && failures.length ? failureState(failures[0].kind)
    : errors.length || missingMakesPartial(missing) ? 'partial' : 'ok';
  return {
    id: account.id, label: account.label, provider: info.id, source: info.name + ' API',
    state, observedAt, windows, resetCredits: null, plan: result.plan ? cleanLabel(result.plan) : fresh || !observedAt ? null : previous?.plan ?? null,
    measures: visible.map((m) => m.partOf && !visibleIds.has(m.partOf) ? { ...m, partOf: undefined } : m),
    measuresLeftOut: measures.length - visible.length, missing: missing.slice(0, 30),
    errors, parts, failures, rejectedSlots: [...rejectedSlots],
    identity: result.identity ?? (!fresh && observedAt ? previous?.identity : undefined), spendDays: result.spendDays,
  };
}
