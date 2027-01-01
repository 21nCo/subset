import type { KeyStore } from './client.js';
import { DashboardError } from './client.js';
import { aboutKey, causeStop, checkStop, type KeyStop } from './keys.js';
import { nameOf, provider, type Account } from './model.js';
import { canKeep, here, placeWords, settle } from './place.js';
import type { UsageStore } from './store.svelte.js';

/** The account the Add page has just added, named above its list. */
export interface Added {
  provider: string; name: string;
  /** What the check found, in words. */
  reads: string;
  checked: boolean;
}
const full = (account: Account) => `${provider(account.provider).name} · ${nameOf(account)}`;

/** The keys this computer keeps for accounts. A key only passes through here, on its way to the service. */
export class AccountKeys {
  keyStore = $state.raw<KeyStore | null>(null);
  added = $state.raw<Added | null>(null);
  private store: UsageStore;
  private loading?: Promise<void>;

  constructor(store: UsageStore) { this.store = store; }

  /** Until the answer is there, the page expects a place for keys: every Mac has one. */
  get available() { return !this.keyStore || canKeep(this.keyStore); }
  get words() { return placeWords(this.keyStore?.platform); }
  /** Accounts that can't be read while the key store is locked. Said once for all of them. */
  get lockedCount() { return this.store.visible.filter((account) => account.state === 'key-locked').length; }

  /** Asks once. A question that failed can be asked again. */
  load() {
    return this.loading ??= this.ask();
  }
  private async ask() {
    const local = this.store.client.local;
    if (!local || this.store.readonly) return;
    try { this.accept(await local.keyStore()); } catch { this.loading = undefined; }
  }
  private accept(next: KeyStore) {
    this.keyStore = next;
    settle(next);
    this.again();
  }
  /** The service found no place for keys after all. */
  lost() { this.accept({ platform: 'linux', ...this.keyStore, ok: false, reason: 'unavailable' }); }
  /** Has the accounts worked out again with the words of this computer. */
  private again() { this.store.profiles = [...this.store.profiles]; }

  /** Saves new keys once the provider takes them; the old ones work until then. `scope` is the ID a new one needs. Null when they are saved. */
  setKeys(account: Account, keys: Record<string, string>, scope?: string) {
    return this.save(account, keys, `New key saved. ${full(account)} uses it now.`, scope);
  }

  /** Copies the keys out of their variables, because the person asked for it. */
  async copyKeys(account: Account): Promise<KeyStop | null> {
    const { name } = provider(account.provider);
    const stop = await this.save(account, 'variables', `Key copied to ${this.words.store}.`);
    if (!stop) return null;
    // Nothing was pasted, so no sentence may speak of a field.
    const kept = account.source.method === 'key';
    const still = kept ? `The key in ${this.words.short} is still in use.` : 'Subset still uses the variable.';
    if (stop.fail === 'offline') return { ...stop, text: `There was no answer from ${name}, so the key couldn’t be checked. Check your internet connection, wait a minute and try again. ${still}` };
    if (stop.fail === 'other' && !stop.text) return { ...stop, text: `Subset couldn’t check the key. ${still}` };
    if (!aboutKey(stop)) return stop;
    if (kept) return { fail: 'other', text: `${name} doesn’t accept the variable’s key. ${still}` };
    if (stop.fail === 'refused') {
      here.refused.set(account.id, Date.now());
      this.again();
    }
    return stop;
  }

  private async save(account: Account, keys: Record<string, string> | 'variables', done: string, scope?: string): Promise<KeyStop | null> {
    const { store } = this;
    const local = store.client.local;
    if (!local || store.readonly) return { fail: 'other', text: 'Keys can’t be changed here.' };
    if (store.actionBusy) return { fail: 'other', text: 'Another change is still being saved. Try again.' };
    store.actionBusy = true;
    try {
      const { saved, check } = await local.setKeys(account.id, keys, false, scope);
      if (saved !== true) {
        const stop = checkStop(check) ?? { fail: 'other' };
        if (stop.fail === 'nowhere') this.lost();
        return stop;
      }
      here.refused.delete(account.id);
      await store.refresh();
      store.say(done);
      return null;
    } catch (cause) {
      if (cause instanceof DashboardError && cause.code === 'key_left') {
        // The new key is saved and in use; only the old one could not be deleted.
        here.refused.delete(account.id);
        await store.refresh();
        store.say(cause.message, true);
        return null;
      }
      const stop = causeStop(cause, scope !== undefined);
      if (stop.fail === 'nowhere') this.lost();
      return stop;
    } finally { store.actionBusy = false; }
  }

  /** Deletes the account's keys and keeps the account. Gives the sentence to show when that failed. */
  async removeKeys(account: Account): Promise<string> {
    const { store } = this;
    const local = store.client.local;
    if (!local || store.readonly || store.actionBusy) return 'Another change is still being saved. Try again.';
    store.actionBusy = true;
    try {
      await local.removeKeys(account.id);
      await store.refresh();
      store.say(`Key removed from ${this.words.store}.`);
      return '';
    } catch (cause) {
      // The key can be gone from the account although its deletion failed.
      await store.refresh();
      return cause instanceof DashboardError ? cause.message : 'Could not remove the key.';
    } finally { store.actionBusy = false; }
  }
}
