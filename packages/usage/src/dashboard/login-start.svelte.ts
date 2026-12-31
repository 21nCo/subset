// "Start when you log in". Only this file, its block in Notices and its block in Settings know about it, besides the store's `login`.
import { DashboardError, type LoginStart } from './client.js';
import { aboutKey } from './keys.js';
import { nameOf,provider, type Account } from './model.js';
import type { UsageStore } from './store.svelte.js';

export const accountName = (account: Account) => `${provider(account.provider).name} · ${nameOf(account)}`;

export class LoginStartState {
  readonly store: UsageStore;
  private state = $state.raw<LoginStart | null>(null);
  saving = $state(false);
  copying = $state(false);
  problem = $state('');
  supported = $derived(this.state?.supported === true);
  on = $derived(this.state?.on === true);
  reason = $derived(this.state?.reason);
  /** One question at a time, and none while an account is being added. */
  offered = $derived.by(() => this.supported && !this.on && this.state?.offer === true && this.store.managedAccounts.length > 0
    && !this.store.asking && !this.store.signInActive && this.store.page !== 'add');
  /** Accounts whose key works and is in a variable, which a program started at login cannot see. */
  byVariable = $derived.by(() => this.store.managedAccounts.filter((account) =>
    Object.keys(account.profile?.credentials ?? {}).length > 0 && account.state !== 'key-missing' && account.state !== 'key-refused'));

  constructor(store: UsageStore) { this.store = store; }

  async load() {
    // Without an answer the setting and the offer stay away.
    try { this.state = await this.store.client.local!.loginStart(); } catch { this.state = null; }
  }

  private async save(change: () => Promise<LoginStart>) {
    if (this.saving) return false;
    this.saving = true;
    this.problem = '';
    try { this.state = await change(); return true; }
    catch (cause) { this.problem = cause instanceof DashboardError ? cause.message : 'Could not save this setting.'; return false; }
    finally { this.saving = false; }
  }
  set(on: boolean) { return this.save(() => this.store.client.local!.setLoginStart(on)); }
  async accept() { if (await this.set(true) && this.on) this.store.say('Subset Usage starts when you log in.'); }
  decline() { return this.save(() => this.store.client.local!.endLoginOffer()); }

  /** One after the other: each asks its provider first. */
  async copyKeys() {
    if (this.copying) return;
    this.copying = true;
    try {
      let copied = 0;
      const refused: string[] = [], failed: string[] = [];
      for (const account of [...this.byVariable]) {
        const stop = await this.store.keys.copyKeys(account);
        if (!stop) copied++;
        else (aboutKey(stop) ? refused : failed).push(accountName(account));
      }
      this.store.say([
        copied ? `${copied} ${copied === 1 ? 'key' : 'keys'} copied.` : '',
        refused.length ? `${refused.join(', ')} ${refused.length === 1 ? 'needs a new key' : 'need new keys'}.` : '',
        failed.length ? `${failed.join(', ')} could not be copied. Try again.` : '',
      ].filter(Boolean).join(' '));
    } finally { this.copying = false; }
  }
}
