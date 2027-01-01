import type { Access as About, AllowedBrowsers, BrowserClient, BrowserAnswer, BrowserRequest } from './browser-client.js';

interface AccessOptions {
  client: () => BrowserClient;
  fallbackCommand: string;
  product: string;
  enabled: () => boolean;
  pageVersion?: () => string | undefined;
  forget: () => void;
  tick: () => void;
  say: (message: string) => void;
  load: () => Promise<void> | void;
}

/** Where a browser stands that may not see anything yet. `failed`: Usage does not answer the question at all.
 *  `other-version`: the program behind this page is not the one the page was installed with. */
export type GateStep = 'ask' | 'waiting' | 'queued' | 'no' | 'late' | 'unavailable' | 'paused' | 'full' | 'failed' | 'other-version';
export interface Gate { step: GateStep; number?: string; retryAt?: string }

const POLL_MS = 1000;
/** So many polls in a row may fail before the page stops waiting. */
const MISSES = 5;
const UNDO_MS = 10_000;
const codeOf = (cause: unknown) => (cause as { code?: unknown } | null)?.code;

/** The same client; `lost` is called when any of its calls finds that this browser may not read any more. */
export function watched<T extends object>(client: T, lost: () => void): T {
  return new Proxy(client, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (value && typeof value === 'object') return watched(value, lost);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        try { return await value.apply(target, args); } catch (cause) {
          if (codeOf(cause) === 'no_session') lost();
          throw cause;
        }
      };
    },
  });
}

/** Whether this browser may open the page, how it asks for that, and the other browsers that may. */
export class Access {
  private readonly options: AccessOptions;
  /** Set while this browser may not see anything. The page then shows the gate and nothing else. */
  gate = $state.raw<Gate | null>(null);
  about = $state.raw<About | null>(null);
  /** The browser as a title names it, and as a sentence does. It has a name only when it says its own. */
  name = $derived(this.about?.browser ?? 'This browser');
  inText = $derived(this.name === 'This browser' ? 'this browser' : this.name);
  /** How this installation is started. */
  get command() {
    const command = this.about?.command;
    return command && /^subset[ -][a-z0-9-]{1,40}$/.test(command) ? command : this.options.fallbackCommand;
  }
  asking = $state(false);
  private request: BrowserRequest | null = null;
  private turn = 0;
  private misses = 0;
  private pollTimer?: ReturnType<typeof setTimeout>;

  allowed = $state.raw<AllowedBrowsers | null>(null);
  /** This browser first, then the last used. */
  browsers = $derived([...this.allowed?.browsers ?? []].sort((a, b) =>
    Number(b.current) - Number(a.current) || Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt)));
  removed = $state.raw<{ ids: string[]; text: string } | null>(null);
  changing = $state(false);
  problem = $state('');
  private undoTimer?: ReturnType<typeof setTimeout>;

  constructor(options: AccessOptions) { this.options = options; }

  private get local() { return this.options.client(); }

  async describe() {
    if (this.about && !this.oldProgram) return;
    this.oldProgram = false;
    try {
      this.about = await this.local.access();
      if (this.options.pageVersion?.() && this.about.version !== this.options.pageVersion?.()) this.stopAtOldProgram();
    } catch (cause) {
      // Every program since 0.5.0 answers this. One that answers anything else is older.
      if (this.options.pageVersion?.() && codeOf(cause) !== 'stopped') this.stopAtOldProgram();
      if (this.gate) this.about = { browser: null, platform: 'linux' }; // Those words are true everywhere.
    }
  }
  /** An update was installed, but the program from before it still runs. What this page sends it can be wrong there. */
  private oldProgram = false;
  private stopAtOldProgram() {
    this.oldProgram = true;
    this.endAsking();
    this.gate = { step: 'other-version' };
    this.forgetBrowsers();
    this.options.forget();
  }

  /** This browser may not read any more: everything about accounts leaves the page. */
  close() {
    if (this.gate || !this.options.enabled()) return;
    this.gate = { step: 'ask' };
    this.forgetBrowsers();
    this.options.forget();
    void this.describe();
  }
  /** The program's own link let this browser in. */
  open() {
    this.cancel();
    this.gate = null;
  }
  /** The page goes away. */
  stop() {
    this.endAsking();
    this.forgetBrowsers();
  }

  private endAsking() {
    this.turn++;
    clearTimeout(this.pollTimer);
    const { request } = this;
    this.request = null;
    this.asking = false;
    return request;
  }

  async ask() {
    if (!this.gate || this.asking) return;
    this.endAsking();
    const { turn } = this;
    this.asking = true;
    try {
      const answer = await this.local.askBrowser();
      const request = 'id' in answer ? answer : null;
      if (turn !== this.turn) {
        if (request) void this.local.stopAsking(request).catch(() => {});
        return;
      }
      this.request = request;
      this.misses = 0;
      await this.take(answer);
      this.pollLater(turn);
    } catch { if (turn === this.turn) this.gate = { step: 'failed' }; }
    finally { if (turn === this.turn) this.asking = false; }
  }

  private async take(answer: BrowserAnswer) {
    if (answer.state === 'yes') return this.enter();
    const step = answer.state;
    if (step === 'paused') this.options.tick(); // The minutes are counted from now.
    this.gate = { step, number: this.request?.number, retryAt: answer.retryAt };
    if (step !== 'waiting' && step !== 'queued') this.endAsking();
  }

  private pollLater(turn: number) {
    if (turn !== this.turn || !this.request) return;
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.poll(turn), POLL_MS);
  }
  private async poll(turn: number) {
    const { request } = this;
    if (!request || turn !== this.turn) return;
    try {
      const answer = await this.local.browserAnswer(request);
      // A yes is given only once, so it also counts when Cancel came at the same moment.
      if (turn !== this.turn && answer.state !== 'yes') return;
      this.misses = 0;
      await this.take(answer);
    } catch {
      if (turn !== this.turn) return;
      if (++this.misses >= MISSES) {
        this.endAsking();
        this.gate = { step: 'failed' };
      }
    }
    this.pollLater(turn);
  }

  async showAgain() {
    const { request, turn } = this;
    if (!request) return;
    const answer = await this.local.showAgain(request).catch(() => null);
    // Only a final answer changes the page, and the next poll brings that too.
    if (answer && turn === this.turn && (answer.state === 'waiting' || answer.state === 'queued')) await this.take(answer);
  }
  cancel() {
    const request = this.endAsking();
    if (request) void this.local.stopAsking(request).catch(() => {});
    if (this.gate) this.gate = { step: 'ask' };
  }

  private async enter() {
    if (!this.gate) return;
    this.endAsking();
    const lasting = await this.local.browsers().then((value) => value.lasting, () => false);
    if (!this.gate) return;
    this.gate = null;
    this.options.say(lasting ? `${this.name} can open ${this.options.product} from now on.` : `${this.name} can open ${this.options.product} until it stops.`);
    await this.options.load();
  }

  async loadBrowsers() {
    try {
      this.allowed = await this.local.browsers();
      this.problem = '';
    } catch { this.problem = 'Could not load the browsers. Open this page again to retry.'; }
  }
  async drop(which: string | 'others') {
    if (this.changing) return;
    this.changing = true;
    this.problem = '';
    this.endUndo();
    try {
      const ids = await this.local.dropBrowsers(which);
      const gone = this.browsers.filter((item) => ids.includes(item.id));
      if (this.allowed) this.allowed = { ...this.allowed, browsers: this.allowed.browsers.filter((item) => !ids.includes(item.id)) };
      if (gone.length) {
        this.removed = { ids, text: gone.length > 1 ? `${gone.length} browsers removed.` : `${gone[0].name ?? 'Unnamed browser'} removed.` };
        this.undoTimer = setTimeout(() => this.endUndo(), UNDO_MS);
      } else await this.loadBrowsers();
    } catch { this.problem = 'Could not remove this. Try again.'; }
    finally { this.changing = false; }
  }
  async undo() {
    const { removed } = this;
    if (!removed || this.changing) return;
    this.changing = true;
    this.endUndo();
    try {
      const back = await this.local.restoreBrowsers(removed.ids);
      await this.loadBrowsers();
      if (back.length < removed.ids.length) this.problem = 'Undo came too late. A removed browser has to ask again.';
    } catch { this.problem = 'Could not undo this. A removed browser has to ask again.'; }
    finally { this.changing = false; }
  }
  private endUndo() {
    clearTimeout(this.undoTimer);
    this.removed = null;
  }
  private forgetBrowsers() {
    this.endUndo();
    this.allowed = null;
    this.problem = '';
  }
}
