import { DEFAULT_APPEARANCE, type Appearance } from '@subset.dev/ui';
import { emptyUsageHistory } from '../history.js';
import { emptyMeasureHistory } from '../measure-history.js';
import { cleanLabel } from '../measures.js';
import { Access, watched } from './access.svelte.js';
import { AccountKeys } from './account-keys.svelte.js';
import { DashboardError, type UsageClient, type Connection, type ConnectedProfile, type Preferences, type Snapshot, type StoredLogins, type Variables } from './client.js';
import { liveAccount, liveAccounts } from './live.js';
import { LoginStartState } from './login-start.svelte.js';
import { CATEGORIES, clock, nameOf, programOf, provider, without, type Account, type Category, type Group } from './model.js';
import { oldPins, read, recall, refreshMinutes, remember, saveDensity, write, type Density } from './look.js';
import { here } from './place.js';
import type { BarStyle, CardLook } from './bars.js';
import type { TileSize } from './tiles.js';
import type { Order } from './order.js';
export { SetupForm, type Draft, type Check } from './setup.svelte.js';

export type Page = 'usage' | 'add';
type MarkChange = { id: string; mark: 'hidden' | 'pinned'; enabled: boolean };

function applyMark<T extends { id: string; hidden?: true; pinned?: true }>(account: T, { id, mark, enabled }: MarkChange): T {
  if (account.id !== id) return account;
  const next = { ...account };
  if (enabled) next[mark] = true; else delete next[mark];
  return next;
}

const message = (cause: unknown, fallback: string) => cause instanceof DashboardError ? cause.message : fallback;
const hasStopped = (cause: unknown) => (cause as { code?: unknown } | null)?.code === 'stopped';
const outcomes: Record<string, string> = {
  reset: 'Reset used. The ChatGPT usage windows were cleared.',
  nothingToReset: 'Nothing to reset right now. No reset was used.',
  noCredit: 'No banked resets are available.', alreadyRedeemed: 'This reset was already used.',
};

export class UsageStore {
  readonly client: UsageClient;
  readonly readonly: boolean;
  private snapshot = $state.raw<Snapshot | null>(null);
  private profileRevision = 0;
  private marksDuringRead?: MarkChange[];
  profiles = $state.raw<ConnectedProfile[]>([]);
  now = $state(Date.now());
  private mapped = $derived(this.snapshot && liveAccounts(this.snapshot.status, this.snapshot.history, this.now,
    this.snapshot.measures ?? emptyMeasureHistory(), this.profiles, this.snapshot.leftOut));
  history = $derived(this.snapshot?.history);
  historyHidden = $derived(this.history?.localSignInHistoryHidden || this.snapshot?.measures?.localSignInHistoryHidden);
  accounts = $derived(this.mapped?.accounts ?? []);
  managedAccounts = $derived.by(() => {
    const observed = new Set(this.accounts.map((account) => account.id));
    return [...this.accounts, ...this.profiles.filter((profile) => !observed.has(profile.id)).map((profile) => ({
      ...liveAccount({ id: profile.id, label: profile.label, provider: profile.provider,
        source: provider(profile.provider).name, state: 'unavailable', plan: null, observedAt: null,
        windows: [], resetCredits: null, errors: [], hidden: profile.hidden, pinned: profile.pinned }, undefined, this.now, undefined, profile),
      state: 'no-reading' as const,
    }))];
  });
  visible = $derived(this.mapped?.visible ?? []);
  hiddenOnes = $derived.by(() => (this.readonly ? this.accounts : this.managedAccounts).filter((account) => account.hidden));
  newer = $derived(this.mapped?.newer ?? 0);
  leftOut = $derived(this.snapshot?.leftOut ?? 0);
  syncedAt = $derived(this.snapshot ? Date.parse(this.snapshot.status.generatedAt) : null);
  syncedMin = $derived(this.syncedAt === null ? 0 : (this.now - this.syncedAt) / 60_000);
  appearance = $state<Appearance>({ ...DEFAULT_APPEARANCE });
  page = $state<Page>('usage');
  /** The provider the add form opens on; null shows the picker first. */
  addProvider = $state<string | null>(null);
  /** The kind of provider the picker starts on. */
  addKind = $state<Category | null>(null);
  detailId = $state<string | null>(null);
  busy = $state(false);

  density = $state<Density>('comfortable');
  percent = $state<'used' | 'left'>('used');
  /** How each limit is drawn. */
  bars = $state<BarStyle>('segments');
  /** How wide an account is on the cards. */
  tileSize = $state<TileSize>('medium');
  /** What a kind of service shows in its own way; the rest follows `percent`, `bars`, `trends` and `tileSize`. */
  kinds = $state<Partial<Record<Category, Partial<CardLook>>>>({});
  /** What the cards of a provider leave out, by the provider's id. */
  off = $state<Record<string, string[]>>({});
  private interval = $state('5');
  get autoRefresh() { return this.interval; }
  set autoRefresh(value: string) {
    if (this.readonly) return;
    this.interval = refreshMinutes(value);
    write('autoRefresh', this.interval);
    this.armTimer();
  }
  private localEnabled = $state(false);
  get localSignIns() { return this.localEnabled; }
  set localSignIns(value: boolean) { void this.answer(value); }
  /** Shows a trend chart on each account. */
  trends = $state(true);
  /** Shows credits and extra usage on coding passes. Elsewhere they are the main figure and always show. */
  money = $state(true);
  order = $state<Order>('default');

  first = $state(true);
  error = $state('');
  /** Nothing answers any more, and the last values are still shown. */
  stopped = $state(false);
  asking = $state(false);
  savingLocal = $state(false);
  actionBusy = $state(false);
  recovering = $state(false);
  signIn = $state.raw<(Connection & { failed?: string }) | null>(null);
  signInActive = $derived(this.recovering || !!this.signIn && ['starting', 'pending', 'validating'].includes(this.signIn.state));
  toast = $state('');
  toastError = $state(false);
  undoId = $state<string | null>(null);
  undoText = $state('');
  variables = $state.raw<Variables>({});
  variablesError = $state('');
  loadingOptions = $state(false);
  storedLogins = $state.raw<StoredLogins>({});
  detail = $derived(this.find(this.detailId));
  readonly access = new Access(this);
  keys = $state.raw(new AccountKeys(this));
  login = $state.raw(new LoginStartState(this));

  constructor(client: UsageClient) {
    this.client = client.local ? watched(client, () => this.access.close()) : client;
    this.readonly = !client.local;
    Object.assign(this, recall(this.readonly));
    this.interval = this.readonly ? '0' : refreshMinutes(read('autoRefresh'));
  }

  remember() {
    remember(this.readonly, { percent: this.percent, trends: this.trends, money: this.money, order: this.order,
      bars: this.bars, tileSize: this.tileSize, kinds: this.kinds, off: this.off }, this.appearance);
  }

  setDensity(density: Density) {
    this.density = density;
    saveDensity(density);
  }
  /** How the cards of one kind of service look, or the look for all kinds. */
  lookOf(kind: Category | null): CardLook { return { bars: this.bars, percent: this.percent, trends: this.trends, tileSize: this.tileSize, ...(kind && this.kinds[kind]) }; }
  /** For one kind, only what differs from all kinds is kept. For all kinds, the change replaces what single kinds had chosen. */
  setLook(kind: Category | null, change: Partial<CardLook>) {
    if (!kind) Object.assign(this, change);
    const all = this.lookOf(null); const names = Object.keys(change) as Array<keyof CardLook>;
    for (const { id } of CATEGORIES) { const own: Partial<CardLook> = { ...this.kinds[id], ...(id === kind ? change : {}) }; for (const name of names) if (!kind || own[name] === all[name]) delete own[name]; if (Object.keys(own).length) this.kinds[id] = own; else delete this.kinds[id]; }
  }
  offOf(id: string): readonly string[] { return this.off[id] ?? []; }
  /** Shows or hides one part on every card of a provider. */
  setPart(id: string, part: string, on: boolean) { const next = this.offOf(id).filter((item) => item !== part); if (!on) next.push(part); if (next.length) this.off[id] = next; else delete this.off[id]; }
  /** An account, or a provider's accounts, as cards show them. */
  onCard(account: Account) { return without(account, this.offOf(account.provider)); }
  groupOnCard(group: Group): Group { return { ...group, accounts: group.accounts.map((account) => this.onCard(account)) }; }
  /** The account whose resets, or whose trend, is open. */
  resetsId = $state<string | null>(null);
  trendId = $state<string | null>(null);
  /** The limit the resets dialog was opened from. */
  resetsFor = $state('');
  /** The tab chosen for a provider whose limits come in groups, by the provider's id. It holds for all of its accounts. */
  tabs = $state<Record<string, string>>({});
  /** The account a jump has just arrived at; it lights up for a moment. */
  flash = $state<string | null>(null);
  resets(id: string, label = '') { this.resetsFor = label; this.resetsId = id; }
  find(id: string | null) { return id === null ? null : this.managedAccounts.find((account) => account.id === id) ?? null; }
  open(id: string) { this.detailId = id; }
  add(id: string | null = null, kind: Category | null = null) { if (this.readonly) return; this.addProvider = id; this.addKind = kind; this.page = 'add'; }
  private toastTimer?: ReturnType<typeof setTimeout>;
  private undoTimer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private mounted = false;
  private orderRead = 0;
  private optionsRead = 0;
  private preferencesRead = 0;
  private loginRead = 0;
  private historyChange = 0;
  private movingPins?: Promise<void>;

  private clearUndo() {
    clearTimeout(this.undoTimer);
    this.undoId = null;
    this.undoText = '';
  }

  say(text: string, error = false) {
    if (this.access.gate) return;
    this.toast = text;
    this.toastError = error;
    clearTimeout(this.toastTimer);
    if (!error) this.toastTimer = setTimeout(() => { this.toast = ''; }, 4000);
  }

  tick(now = Date.now()) { this.now = clock.now = now; }

  private armTimer() {
    clearInterval(this.refreshTimer);
    if (this.mounted && !this.readonly && this.interval !== '0') {
      this.refreshTimer = setInterval(() => {
        if (!document.hidden && !this.busy && !this.actionBusy) void this.refresh({ quiet: true });
      }, Number(this.interval) * 60_000);
    }
  }

  /** Call once from onMount. A read-only view receives its first result from the host. */
  start() {
    this.mounted = true;
    this.tick();
    const timer = setInterval(() => this.tick(), 30_000);
    const local = this.client.local;
    const poll = local ? setInterval(() => void this.pollConnection(), 2000) : undefined;
    const open = async (initial: boolean) => {
      if (!local) return;
      const changed = await local.startSession();
      if (!this.mounted) return;
      if (changed) this.access.open();
      if (initial || changed) await this.load();
    };
    const hash = () => { void open(false); };
    if (local) {
      this.recovering = true;
      window.addEventListener('hashchange', hash);
      void open(true);
    }
    this.armTimer();
    return () => {
      this.mounted = false;
      this.access.stop();
      this.orderRead++; this.loginRead++; this.optionsRead++; this.preferencesRead++;
      clearInterval(timer); clearInterval(poll); clearInterval(this.refreshTimer); clearTimeout(this.toastTimer); this.clearUndo();
      if (local) window.removeEventListener('hashchange', hash);
    };
  }

  async load() {
    if (!this.client.local) return;
    // The offer to start at login waits for the question about local sign-ins.
    await Promise.all([this.refresh(), this.loadPreferences().then(() => this.login.load()), this.keys.load(), this.access.describe(), this.recoverConnection()]);
  }

  /** This browser may not read any more. Nothing about accounts stays, and an answer still under way is dropped. */
  forget() {
    this.orderRead++; this.optionsRead++; this.preferencesRead++; this.loginRead++; this.profileRevision++;
    this.snapshot = null; this.profiles = []; this.variables = {}; this.variablesError = ''; this.storedLogins = {}; this.signIn = null;
    this.detailId = this.resetsId = this.trendId = this.flash = this.addProvider = this.addKind = null;
    this.resetsFor = ''; this.tabs = {}; this.page = 'usage'; this.resetKeys.clear();
    this.localEnabled = this.asking = this.recovering = this.busy = this.loadingOptions = this.stopped = false;
    this.first = true; this.error = '';
    clearTimeout(this.toastTimer); this.toast = ''; this.clearUndo();
    here.refused.clear(); this.keys = new AccountKeys(this); this.login = new LoginStartState(this);
  }

  /** A validated host result. A failed read never replaces the last valid snapshot. */
  receive(next: Snapshot) {
    // Not syncedAt: a server render would keep the empty value it has before the first reading.
    if (this.snapshot && Date.parse(next.status.generatedAt) < Date.parse(this.snapshot.status.generatedAt)) return;
    this.tick();
    this.snapshot = { ...this.snapshot, ...next };
    this.first = false;
    this.error = '';
    this.stopped = false;
  }

  /** `quiet`: a refresh nobody asked for. */
  async refresh(options?: { quiet?: boolean }) {
    if (this.access.gate) return;
    const order = ++this.orderRead;
    const historyChange = this.historyChange;
    const profileRevision = this.profileRevision;
    const marks: MarkChange[] = [];
    this.marksDuringRead = marks;
    this.busy = true;
    const local = this.client.local;
    const profiles = local?.profiles().catch((cause) => {
      // When nothing answers, the read of the status says so for both.
      if (order === this.orderRead && !hasStopped(cause)) this.say(message(cause, 'Could not load connected accounts.'), true);
    });
    try {
      const next = await this.client.status(options);
      if (!next || order !== this.orderRead || (this.syncedAt !== null && Date.parse(next.status.generatedAt) < this.syncedAt)) return;
      const status = marks.length
        ? { ...next.status, accounts: next.status.accounts.map((account) => marks.reduce(applyMark, account)) }
        : next.status;
      this.receive({ ...next, status });
      const [quota, measures, connected] = await Promise.all([
        this.client.history?.().catch(() => undefined), this.client.measureHistory?.().catch(() => undefined), profiles,
      ]);
      const current = this.snapshot;
      if (order !== this.orderRead || !current ||
          (current.status !== status && (!marks.length || current.status.generatedAt !== status.generatedAt))) return;
      if (historyChange === this.historyChange) {
        this.snapshot = { ...current, history: quota ?? current.history, measures: measures ?? current.measures };
      }
      if (connected && profileRevision === this.profileRevision) {
        this.profiles = connected.map((profile) => marks.reduce(applyMark, profile));
        if (!this.movingPins) this.movingPins = this.movePins(connected).finally(() => { this.movingPins = undefined; });
        await this.movingPins;
      }
    } catch (cause) {
      if (order === this.orderRead) {
        this.stopped = hasStopped(cause) && !!this.snapshot;
        this.error = this.stopped ? '' : message(cause, 'Subset Usage doesn’t answer. If it has stopped, start it again.');
      }
    } finally {
      if (this.marksDuringRead === marks) this.marksDuringRead = undefined;
      if (order === this.orderRead) { this.busy = false; this.first = false; this.tick(); }
    }
  }

  private async movePins(profiles: ConnectedProfile[]) {
    const local = this.client.local;
    if (!local || read('pinsMoved') === 'true') return;
    try {
      for (const id of new Set(oldPins())) {
        if (profiles.some((item) => item.id === id) && !this.find(id)?.pinned) {
          await local.patch(id, { pinned: true });
          this.updateMark(id, 'pinned', true);
        }
      }
      write('pinsMoved', 'true');
    } catch { this.say('Could not save all pins. Subset will try again on refresh.', true); }
  }

  private updateMark(id: string, mark: 'hidden' | 'pinned', enabled: boolean) {
    const change = { id, mark, enabled };
    this.marksDuringRead?.push(change);
    this.profiles = this.profiles.map((profile) => applyMark(profile, change));
    if (!this.snapshot) return;
    const { status } = this.snapshot;
    const accounts = status.accounts.map((item) => applyMark(item, change));
    this.snapshot = { ...this.snapshot, status: { ...status, accounts } };
  }

  async retry(id: string) {
    if (!this.find(id)) return;
    await this.refresh();
    const item = this.find(id);
    if (!this.error && !this.stopped && item?.state === 'signed-out') this.say(`${provider(item.provider).name} is still signed out.`);
    if (!this.error && !this.stopped && item?.state === 'sign-in-refused') this.say(`${provider(item.provider).name} still refuses this sign-in.`);
    if (!this.error && !this.stopped && item?.state === 'sign-in-ran-out') this.say(`This sign-in isn’t renewed yet. Open ${programOf(item.usage.provider)} first.`);
  }

  private async run(action: () => Promise<void>, fallback: string, onError: (text: string) => void | Promise<void> = (text) => this.say(text, true)) {
    if (this.readonly || this.actionBusy) return false;
    this.actionBusy = true;
    try { await action(); return true; }
    catch (cause) { await onError(message(cause, fallback)); return false; }
    finally { this.actionBusy = false; }
  }

  pin(id: string, onError?: (text: string) => void) {
    return this.run(async () => {
      const pinned = !this.find(id)?.pinned;
      await this.client.local!.patch(id, { pinned });
      this.updateMark(id, 'pinned', pinned);
      await this.refresh();
    }, 'Could not save the pin.', onError);
  }
  hide(id: string, onError?: (text: string) => void) {
    return this.run(async () => {
      const account = this.find(id);
      if (!account?.profile || account.hidden) return;
      await this.client.local!.patch(id, { hidden: true });
      this.updateMark(id, 'hidden', true);
      this.clearUndo();
      this.undoText = `${provider(account.provider).name} · ${nameOf(account)} hidden.`;
      this.undoId = id;
      this.undoTimer = setTimeout(() => this.clearUndo(), 10_000);
      if (account.alsoIn || account.state === 'no-reading') void this.refresh();
    }, 'Could not hide this account.', onError);
  }

  show(ids: string[], onError?: (text: string) => void) {
    return this.run(async () => {
      const failed: string[] = [];
      let merged = false;
      for (const id of ids) {
        const account = this.find(id);
        if (!account?.hidden) continue;
        try {
          await this.client.local!.patch(id, { hidden: false });
          this.updateMark(id, 'hidden', false);
          if (this.undoId === id) this.clearUndo();
          merged ||= !!account.alsoIn || account.state === 'no-reading';
        } catch { failed.push(nameOf(account)); }
      }
      if (merged) void this.refresh();
      if (failed.length) throw new DashboardError(`Could not show ${failed.join(', ')}.`);
      this.say(ids.length === 1 ? 'Account shown.' : 'Accounts shown.');
    }, 'Could not show these accounts.', onError);
  }

  rename(id: string, name: string, onError?: (text: string) => void) {
    return this.run(async () => {
      const label = cleanLabel(name.trim());
      await this.client.local!.patch(id, { label });
      await this.refresh();
      this.say(label ? 'Account renamed.' : 'Name cleared.');
    }, 'Could not rename this account.', onError);
  }
  remove(id: string, onError: (text: string) => void, onClose: () => Promise<void>) {
    return this.run(async () => {
      const account = this.find(id);
      // The account can be gone although its key could not be deleted.
      const left = await this.client.local!.remove(id).then(() => '', (cause) => {
        if (cause instanceof DashboardError && cause.code === 'key_left') return cause.message;
        throw cause;
      });
      this.profiles = this.profiles.filter((profile) => profile.id !== id);
      const close = this.detailId === id;
      if (close) this.detailId = null;
      if (this.undoId === id) this.clearUndo();
      if (this.snapshot) {
        const { status } = this.snapshot;
        this.snapshot = { ...this.snapshot, status: { ...status, accounts: status.accounts.filter((item) => item.id !== id) } };
      }
      if (close) await onClose();
      await this.refresh();
      if (left) this.say(left, true);
      else if (account) this.say(`${nameOf(account)} removed.`);
    }, 'Could not remove this account.', async (text) => {
      onError(text);
      const profiles = await this.client.local!.profiles().catch(() => undefined);
      if (profiles) {
        this.profileRevision++;
        this.profiles = profiles;
      }
    });
  }
  install(id: string) {
    return this.run(async () => {
      const state = this.find(id)?.collector?.state;
      if (state !== 'installed' && state !== 'not-installed' && state !== 'replaced') throw new DashboardError('Check the collector settings first.');
      await this.client.local!.collector(id, state !== 'installed');
      await this.refresh();
      this.say(state === 'installed' ? 'Collector removed. The previous status line was restored.'
        : 'Collector installed. Quota appears after the next response in a CLI session.');
    }, 'Could not change the collector.');
  }

  private resetKeys = new Map<string, { key: string; at: number }>();
  useReset(id: string) {
    if (!this.find(id)?.banked) return Promise.resolve(false);
    return this.run(async () => {
      const pending = this.resetKeys.get(id);
      const request = pending && Date.now() - pending.at < 600_000 ? pending : { key: crypto.randomUUID(), at: Date.now() };
      this.resetKeys.set(id, request);
      const { outcome } = await this.client.local!.reset(id, request.key);
      this.resetKeys.delete(id);
      await this.refresh();
      this.say(outcomes[outcome] ?? 'ChatGPT responded to the reset.');
    }, 'Could not use a reset.');
  }
  clearHistory() {
    return this.run(async () => {
      await this.client.local!.clearHistory();
      this.historyChange++;
      if (this.snapshot) this.snapshot = { ...this.snapshot, history: emptyUsageHistory(), measures: emptyMeasureHistory() };
      this.say('Usage history cleared.');
    }, 'Could not clear usage history.');
  }

  private acceptPreferences(value: Preferences) {
    this.localEnabled = value.localCredentials === true;
    this.asking = value.localCredentialsChosen === false;
    if (!this.localEnabled) this.storedLogins = {};
    if (this.page === 'add') void this.loadOptions();
  }
  private async loadPreferences() {
    const local = this.client.local;
    if (!local) return;
    const order = ++this.preferencesRead;
    try {
      const value = await local.preferences();
      if (order === this.preferencesRead) this.acceptPreferences(value);
    } catch (cause) {
      if (order === this.preferencesRead) this.say(message(cause, 'Could not load local sign-in settings.'), true);
    }
  }
  async answer(use: boolean) {
    const local = this.client.local;
    if (!local || this.savingLocal) return;
    this.savingLocal = true;
    const order = ++this.preferencesRead;
    try {
      const value = await local.setPreferences(use);
      if (order !== this.preferencesRead) return;
      if (!value.localCredentials) this.snapshot = null;
      this.acceptPreferences(value);
      this.say(this.localEnabled ? 'Local sign-ins turned on. Refreshing…' : 'Local sign-ins turned off.');
      await this.refresh();
    } catch (cause) { this.say(message(cause, 'Could not save this setting.'), true); }
    finally { this.savingLocal = false; }
  }
  async loadOptions() {
    const local = this.client.local;
    if (!local) return;
    const order = ++this.optionsRead;
    this.loadingOptions = true;
    const [variables, logins] = await Promise.all([local.variables().catch(() => null),
      this.localEnabled ? local.storedLogins().catch(() => null) : {}]);
    if (order !== this.optionsRead) return;
    this.loadingOptions = false;
    this.variablesError = variables ? '' : 'Could not load variable names. Reopen Add account to try again.';
    this.variables = variables ?? {};
    this.storedLogins = this.localEnabled && logins ? logins : {};
    if (!logins && this.localEnabled) this.say('Could not load stored sign-ins. Reopen Add account to try again.', true);
  }

  private async connection(next: Connection | null) {
    if (!next || next.state === 'cancelled' || next.state === 'connected') {
      this.signIn = null;
      if (next?.state === 'connected') { await this.refresh(); this.say('ChatGPT account connected.'); }
      if (next?.state === 'cancelled') this.say('Sign-in cancelled.');
      return;
    }
    let authUrl: string | null = null;
    if (next.state === 'pending' && next.authUrl) {
      try {
        const url = new URL(next.authUrl);
        if (['https://chatgpt.com', 'https://auth.openai.com'].includes(url.origin) && !url.username && !url.password) authUrl = url.href;
      } catch { /* The link cannot be opened. Cancellation is still available. */ }
    }
    this.signIn = { id: next.id, state: next.state, authUrl, failed: next.state === 'error' ? next.error || 'Try again.' : undefined };
  }
  async recoverConnection() {
    const local = this.client.local;
    if (!local) return;
    this.recovering = true;
    const order = ++this.loginRead;
    try {
      const active = await local.activeLogin();
      if (order === this.loginRead) await this.connection(active);
    } catch (cause) {
      this.say(message(cause, 'Could not recover sign-in progress. Reload to retry before starting another sign-in.'), true);
    } finally { if (order === this.loginRead) this.recovering = false; }
  }
  private polling = false;
  async pollConnection() {
    const local = this.client.local, current = this.signIn;
    if (!local || !current || this.recovering || this.polling || !this.signInActive) return;
    const order = this.loginRead;
    this.polling = true;
    try {
      const next = await local.login(current.id);
      if (order !== this.loginRead || this.signIn?.id !== current.id) return;
      await this.connection({ ...current, ...next });
      if (next.state === 'pending' && !this.signIn?.authUrl) await this.recoverConnection();
    } catch (cause) {
      if (order !== this.loginRead) return;
      if (message(cause, '') === 'Sign-in was not found.') {
        this.signIn = null;
        this.say('The sign-in was interrupted because the usage server restarted. Start it again.', true);
      } else this.say(message(cause, 'Could not check sign-in progress.'), true);
    } finally { this.polling = false; }
  }
  async startLogin(label: string) {
    const local = this.client.local;
    if (!local || this.signInActive) return false;
    const order = ++this.loginRead;
    this.recovering = true;
    try {
      const next = await local.startLogin(cleanLabel(label.trim()));
      if (order !== this.loginRead) return false;
      await this.connection(next);
      return true;
    } catch (cause) {
      if (order === this.loginRead) this.signIn = { id: '', state: 'error', failed: message(cause, 'Could not start ChatGPT sign-in.') };
      return false;
    } finally { if (order === this.loginRead) this.recovering = false; }
  }
  async cancelConnection() {
    const local = this.client.local, current = this.signIn;
    if (!local || this.recovering || !current || !['starting', 'pending'].includes(current.state)) return;
    const order = ++this.loginRead;
    this.recovering = true;
    try {
      const next = await local.cancelLogin(current.id);
      if (order === this.loginRead) await this.connection(next);
    } catch (cause) { this.say(message(cause, 'Could not cancel sign-in.'), true); }
    finally { if (order === this.loginRead) this.recovering = false; }
  }
  dismissConnection() { if (this.signIn?.failed) this.signIn = null; }

  async copy(value: string) {
    try { await navigator.clipboard.writeText(value); this.say('Copied to clipboard.'); }
    catch { this.say('Clipboard access is unavailable. Select the text to copy it.', true); }
  }
}
