import { credentialEnvAllowed, HARNESS_PROVIDERS, type KnownUsageProvider } from '../index.js';
import { cleanLabel, isErrorKind } from '../measures.js';
import { DashboardError, validAddition, validKey, type Addition } from './client.js';
import { aboutKey, causeStop, checkStop, readsText, stopText, type KeyStop } from './keys.js';
import { errorText } from './live.js';
import { keyNeed, loginName, loginOptions, loginService, provider, toolName, type Method } from './model.js';
import type { UsageStore } from './store.svelte.js';

export interface Draft {
  provider: string; method: Method; name: string; /** Pasted keys by slot. They stand nowhere else on the page. */ keys: Record<string, string>;
  credentials: Record<string, string>; scope: string; value: string; folder: string; install: boolean;
}
export type Check = { state: 'idle' | 'checking' | 'ok' | 'missing' | 'refused' | 'failed'; text: string; gives?: string[]; /** Why a pasted key was not taken. */ stop?: KeyStop };
interface Option {
  value: string; text: string; /** Where the sign-in is kept, and what adding it leaves as it is. */ from?: string; note?: string; usedBy?: string; ask?: 'browser' | 'folder';
  stored?: { provider: KnownUsageProvider; login: string; entryId?: string };
}
const initial = (): Draft => ({ provider: '', name: '', method: 'env', keys: {}, credentials: {}, scope: '', value: '', folder: '', install: true });
const reported = new Set(['quota', 'credit', 'spend', 'budget', 'entitlement']);
/** These can say which teams a token belongs to. The token is in the slot `team`. */
const TEAMS = new Set(['vercel', 'vercel-ai-gateway']);

export class SetupForm {
  draft = $state<Draft>(initial());
  check = $state<Check>({ state: 'idle', text: '' });
  query = $state('');
  busy = $state(false);
  /** The teams of the pasted token. Empty until they are known, and when the token may not list them. */
  teams = $state.raw<Array<{ id: string; name: string }>>([]);
  readonly restart = 'Set or change the variable where Subset runs and restart Subset.';
  private store: UsageStore;
  private revision = 0;
  private asked?: Promise<void>;
  private turn = 0;

  constructor(store: UsageStore, id: string | null = null) {
    this.store = store;
    if (id) this.choose(id);
    void store.loadOptions();
  }
  get item() {
    const item = provider(this.draft.provider);
    return item.id === 'unknown' ? null : item;
  }
  get siblings() { return this.store.visible.filter((account) => account.provider === this.draft.provider); }
  get fields() { return this.item?.credentials ?? []; }
  get scopeField() { return this.item?.scopeField; }
  get scopeHelp() {
    const hint = this.draft.method === 'key' && this.item ? keyNeed(this.item.id).idHint : undefined;
    return hint?.replace('Cmd', this.store.keys.words.command) ?? this.item?.scopeHelp;
  }
  get variablesError() { return this.draft.method === 'env' ? this.store.variablesError : ''; }
  get factory() { return this.item?.id === 'factory-droid'; }
  /** This computer has a place for keys. Without one, only a variable is left. */
  get keeps() { return this.store.keys.available; }
  get methods(): Method[] { return (this.item?.methods ?? []).map((method) => method === 'key' && !this.keeps ? 'env' : method); }
  get needsLocal() {
    return this.draft.method === 'signin' && !this.store.localSignIns
      && (this.item?.signIn === 'local-login' || this.item?.id === 'amp' || ['current', 'claude-default'].includes(this.draft.value));
  }
  get canInstall() { return this.item?.id === 'antigravity' || (this.draft.value === 'folder' && !!this.draft.folder.trim()); }
  get signins() {
    const id = this.item?.id;
    const options: Option[] = [];
    const used = (which: 'current' | 'defaultClaude') => { const account = this.siblings.find((item) => item.profile?.[which]); return { usedBy: account?.name, from: account?.source.value }; };
    if (id === 'codex-chatgpt') options.push(
      { value: 'current', text: loginOptions.current, ...used('current') },
      { value: 'browser', text: loginOptions.browser, ask: 'browser', note: 'Codex stays signed in as it is.' });
    if (id === 'claude-code') options.push(
      { value: 'claude-default', text: loginOptions['claude-default'], ...used('defaultClaude') },
      { value: 'folder', text: loginOptions.folder, ask: 'folder' });
    if (this.store.localSignIns && id) {
      for (const tool of HARNESS_PROVIDERS) {
        if (tool === 'unknown') continue;
        for (const { kind, entryId, email } of this.store.storedLogins[tool] ?? []) {
          if (!loginService.has(kind) || (loginService.get(kind) !== id && tool !== id)
            || (id === 'opencode' && kind !== 'opencode-go')) continue;
          options.push({ value: JSON.stringify([tool, kind, entryId]), text: `${email ? cleanLabel(email) : loginName(kind)}, from ${toolName(tool)}`, from: `${toolName(tool)} login`,
            stored: { provider: tool, login: kind, ...(entryId ? { entryId } : {}) } });
        }
      }
    }
    return options;
  }
  found(slot: string) {
    const item = this.item;
    if (!item) return [];
    const names = this.store.variables[item.id]?.[slot];
    if (!Array.isArray(names)) return [];
    return names.filter((name) => credentialEnvAllowed(item.id, name, slot)).slice(0, 20)
      .map((value) => ({ value, usedBy: this.siblings.find((account) => account.credentials?.[slot] === value)?.name }));
  }
  fieldError(slot: string) {
    const value = this.draft.credentials[slot];
    if (!value || !this.item) return '';
    return credentialEnvAllowed(this.item.id, value, slot) ? '' : 'That looks like a key or a variable for another provider. Enter only the variable name.';
  }
  /** What the provider says against the key in this slot. */
  keyError(slot: string) {
    const { stop, text } = this.check;
    return aboutKey(stop) && (stop?.slot ?? this.fields[0]?.slot) === slot ? text : undefined;
  }
  get scopeError() {
    if (this.check.stop?.fail === 'id') return this.check.text;
    const value = this.draft.scope;
    return value && this.scopeField && !new RegExp(this.scopeField.pattern).test(value) ? 'Check the ID.' : '';
  }
  /** Something other than the key or the ID stopped it, so the same key can be tried again. */
  get again() { return this.check.state === 'failed' && !aboutKey(this.check.stop) && this.check.stop?.fail !== 'id'; }

  choose(id: string) {
    const item = provider(id);
    this.draft = initial();
    this.store.keys.added = null;
    if (item.id !== 'unknown') {
      this.draft.provider = id;
      this.method(item.methods[0]);
    }
    this.reset();
  }
  /** Back to the list, or away from the page. No key stays behind. */
  leave() {
    this.forgetTeams();
    this.draft = initial();
    this.reset();
  }
  method(next: Method) {
    const empty = () => Object.fromEntries(this.fields.map(({ slot }) => [slot, '']));
    this.forgetTeams();
    this.draft.method = next === 'key' && !this.keeps ? 'env' : next;
    this.draft.keys = empty();
    this.draft.credentials = empty();
    this.draft.scope = this.draft.value = this.draft.folder = '';
    this.reset();
  }
  pick(slot: string, value: string) {
    if (!this.found(slot).some((entry) => entry.value === value)) return;
    this.draft.credentials[slot] = value;
    this.reset();
  }
  /** Handle before the input binding can put clipboard contents on the page. */
  paste(slot: string, event: ClipboardEvent) {
    event.preventDefault();
    const name = event.clipboardData?.getData('text/plain').trim();
    if (name && this.found(slot).some((entry) => entry.value === name)) this.pick(slot, name);
    else {
      this.draft.credentials[slot] = '';
      this.reset();
      this.check = { state: 'missing', text: `Paste only a variable name that is set. ${this.restart}` };
    }
  }
  reset() { this.revision++; this.check = { state: 'idle', text: '' }; }

  /** Another key is in the field, so what is known about the one before is gone. */
  typed(slot: string) {
    if (slot === 'team') {
      if (this.teams.length) this.draft.scope = '';
      this.forgetTeams();
    }
    this.reset();
  }
  private forgetTeams() { this.turn++; this.asked = undefined; this.teams = []; }
  /** Asks once for each token which teams it belongs to. */
  lookUp(): Promise<void> {
    if (this.store.readonly || this.draft.method !== 'key' || !TEAMS.has(this.draft.provider) || !validKey(this.draft.keys.team)) return Promise.resolve();
    return this.asked ??= this.readTeams(++this.turn);
  }
  private async readTeams(turn: number) {
    const body = { provider: this.draft.provider as Addition['provider'], keys: { team: this.draft.keys.team.trim() } };
    let teams: Array<{ id: string; name: string }> | null = null;
    // Without an answer the field for the ID stays.
    try { teams = await this.store.client.local!.teams(body); } catch { /* The check says what is wrong with a token. */ }
    if (turn !== this.turn) return;
    const pattern = new RegExp(this.scopeField!.pattern);
    this.teams = Array.isArray(teams) ? teams.filter((team) => pattern.test(team.id)) : [];
    if (this.teams.length === 1) this.draft.scope = this.teams[0].id;
    else if (this.teams.length && !this.teams.some(({ id }) => id === this.draft.scope)) this.draft.scope = '';
  }

  private addition(): Addition | null {
    const item = this.item;
    const { method, name, value, folder, scope, credentials, keys } = this.draft;
    if (!item || item.id === 'unknown' || !this.methods.includes(method === 'env' && this.keeps ? 'key' : method) || this.needsLocal || name.length > 80) return null;
    const body: Addition = { provider: item.id, label: cleanLabel(name.trim()) };
    if (this.factory && folder.trim()) body.factoryHome = folder.trim();
    if (method === 'key') {
      const pasted = this.fields.flatMap(({ slot }) => keys[slot]?.trim() ? [[slot, keys[slot].trim()]] : []);
      if (!keys[this.fields[0].slot]?.trim() || (this.teams.length > 1 && !scope)) return null;
      body.keys = Object.fromEntries(pasted);
      if (scope) body.scope = scope;
    } else if (method === 'env') {
      if (!credentials[this.fields[0].slot] || this.store.loadingOptions || this.variablesError) return null;
      body.credentials = Object.fromEntries(this.fields.flatMap(({ slot }) => credentials[slot] ? [[slot, credentials[slot]]] : []));
      if (scope) body.scope = scope;
    } else {
      const selected = this.signins.find((entry) => entry.value === value);
      if (selected?.usedBy || (!selected && (this.signins.length || HARNESS_PROVIDERS.includes(item.id)))) return null;
      if (selected?.stored) Object.assign(body, selected.stored);
      if (selected?.ask === 'folder' && folder.trim()) body.claudeConfigDir = folder.trim();
      if (selected?.ask === 'browser' && this.store.signInActive) return null;
    }
    return validAddition(body) ? body : null;
  }
  /** Only the team is missing, and the token was not asked for it yet: the check does that first. */
  private get teamToCome() {
    const { method, provider: id, keys, scope, name } = this.draft;
    return method === 'key' && TEAMS.has(id) && !this.asked && !scope && name.length <= 80
      && validKey(keys.team) && this.fields.every(({ slot, required }) => keys[slot]?.trim() ? validKey(keys[slot]) : !required);
  }
  get ready() { return !this.store.readonly && !this.busy && (!!this.addition() || this.teamToCome); }

  /** Check and save exactly the same input. Changing fields during the check invalidates it. */
  async submit() {
    if (this.draft.method === 'key') return this.submitKeys();
    const local = this.store.client.local;
    const body = this.addition();
    if (!local || !body || this.busy) return false;
    const { value, install } = this.draft;
    const revision = this.revision;
    const canInstall = this.canInstall;
    this.busy = true;
    this.check = { state: 'checking', text: `Asking ${this.item!.name}…` };
    try {
      if (value === 'browser') {
        const started = await this.store.startLogin(body.label ?? '');
        this.reset();
        return started;
      }
      if (body.credentials) {
        for (const [slot, variable] of Object.entries(body.credentials)) {
          const names = this.found(slot);
          // The list ends at 20 names; a name beyond it is for the server to check.
          if (names.length < 20 && !names.some((option) => option.value === variable)) {
            this.check = { state: 'missing', text: `${variable} isn’t set where Subset runs. Set it, then restart Subset.` };
            return false;
          }
        }
        const result = await local.check(body);
        if (revision !== this.revision || JSON.stringify(this.addition()) !== JSON.stringify(body)) {
          this.reset();
          return false;
        }
        if (!Array.isArray(result.gives) || !Array.isArray(result.errors)) {
          this.check = { state: 'refused', text: 'Could not check this account.' };
          return false;
        }
        const gives = result.gives.filter((name) => reported.has(name));
        const problems = new Set(result.errors.flatMap((error) =>
          isErrorKind(error.kind) ? [errorText(error.kind, body.provider, error.message)] : []));
        const refused = !['ok', 'partial', 'blocked'].includes(result.state)
          || result.errors.some(({ kind }) => kind === 'key_rejected' || kind === 'missing_key');
        const summary = gives.length ? `Subset can read ${gives.join(', ')}.` : problems.size ? '' : refused ? 'Could not check this account.' : 'No figures came back yet.';
        this.check = { state: refused ? 'refused' : 'ok', gives, text: [summary, ...problems].filter(Boolean).join(' ') };
        if (refused) return false;
      }
      const added = value === 'current' || value === 'claude-default' ? await local.quickAdd(value) : await local.add(body);
      let installed = false;
      if (canInstall && install) {
        try { await local.collector(added.id, true); installed = true; this.store.say('Account added and its collector installed.'); }
        catch { this.store.say('Account added, but the collector was not installed. Check its settings.', true); }
      } else {
        const prefix = value === 'current' ? 'Current ' : value === 'claude-default' ? 'Default ' : '';
        const note = body.credentials ? ` ${this.check.text}` : '';
        this.store.say(`${prefix}${provider(body.provider).name} account added.${note}`);
      }
      await this.store.refresh();
      if (provider(body.provider).signIn === 'snapshot' && !installed && value !== 'claude-default') this.store.open(added.id);
      this.reset();
      return true;
    } catch (cause) {
      this.check = { state: 'refused', text: cause instanceof DashboardError ? cause.message : 'Could not add this account.' };
      return false;
    } finally { this.busy = false; }
  }

  /** Adds the key although its provider doesn't answer. The next refresh checks it. */
  keep() { return this.check.stop?.fail === 'offline' ? this.submitKeys(true) : Promise.resolve(false); }

  /** First the provider's yes, then the key store. Nothing is saved before the yes, except when the person asked for that. */
  private async submitKeys(unchecked = false): Promise<boolean> {
    const local = this.store.client.local;
    const item = this.item;
    if (!local || !item || !this.ready) return false;
    const revision = this.revision;
    this.busy = true;
    this.check = { state: 'checking', text: unchecked ? `Adding ${item.name}…` : `Asking ${item.name}…` };
    let accepted = false;
    try {
      if (!unchecked) await this.lookUp();
      if (revision !== this.revision) return false;
      const body = this.addition();
      // The token has several teams, or can't name them. The form now asks for the ID.
      if (!body) { this.reset(); return false; }
      let gives: string[] = [];
      if (!unchecked) {
        const result = await local.check(body);
        if (revision !== this.revision) return false;
        if (JSON.stringify(this.addition()) !== JSON.stringify(body)) { this.reset(); return false; }
        const stop = checkStop(result);
        if (stop) return this.stopped(stop);
        gives = result.gives;
        accepted = true;
      }
      await local.add(body);
      const name = body.label ? `${item.name} · ${body.label}` : item.name;
      // The person can have left while it was saved.
      if (revision === this.revision) {
        this.leave();
        this.store.keys.added = { provider: item.id, name, reads: readsText(gives), checked: !unchecked };
      } else this.store.say(`${name} is added.`);
      void this.store.refresh();
      return true;
    } catch (cause) {
      return revision === this.revision ? this.stopped(causeStop(cause, !accepted)) : false;
    } finally { this.busy = false; }
  }
  private stopped(stop: KeyStop) {
    // No place for keys after all: the form for a variable takes over.
    if (stop.fail === 'nowhere') { this.store.keys.lost(); this.method('env'); }
    else this.check = { state: 'failed', stop, text: stopText(this.item!, stop, this.store.keys.words) };
    return false;
  }
}
