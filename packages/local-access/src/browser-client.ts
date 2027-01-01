export interface Access { /** Null when the browser does not say its own name. */ browser: string | null; command?: string; platform: 'mac' | 'windows' | 'linux'; /** Missing in a program from before 0.5.0. */ version?: string }
export type BrowserState = 'waiting' | 'queued' | 'no' | 'late' | 'unavailable' | 'paused' | 'full' | 'yes';
export interface BrowserRequest { id: string; number: string; secret: string; state: BrowserState }
export interface BrowserAnswer { state: BrowserState; retryAt?: string }
export interface AllowedBrowser { id: string; name: string | null; addedAt: string; lastUsedAt: string; current: boolean }
export interface AllowedBrowsers { browsers: AllowedBrowser[]; /** Sign-ins go on after Usage stops. */ lasting: boolean; /** A newer Devroll would make them last. */ update: boolean }

export interface BrowserClient {
  startSession(signal?: AbortSignal): Promise<boolean>;
  access(): Promise<Access>;
  askBrowser(): Promise<BrowserRequest | BrowserAnswer>;
  browserAnswer(request: BrowserRequest): Promise<BrowserAnswer>;
  showAgain(request: BrowserRequest): Promise<BrowserAnswer>;
  stopAsking(request: BrowserRequest): Promise<unknown>;
  browsers(): Promise<AllowedBrowsers>;
  dropBrowsers(which: string): Promise<string[]>;
  restoreBrowsers(ids: string[]): Promise<string[]>;
}

type Request = <T>(path: string, method?: string, body?: object, more?: Record<string, string>, allow?: number[], signal?: AbortSignal) => Promise<T>;

/** The page's half of the session; a different tab of the same browser may have updated it. */
export function sessionStorageFor(name: string) {
  let unstored = '';
  return {
    key() {
      try { return localStorage.getItem(name) ?? unstored; } catch { return unstored; }
    },
    keep(session: unknown) {
      if (typeof session !== 'string' || !session) return;
      unstored = session;
      try { localStorage.setItem(name, session); } catch { /* It then lasts as long as this page. */ }
    }
  };
}
export const linkNonce = () => /^#session=([\w-]+)$/.exec(location.hash)?.[1];

export function browserClient(api: Request, keep: (session: unknown) => void, pathId: (id: string) => string): BrowserClient {
  const asked = (request: BrowserRequest, method: string, end = '') =>
    api<BrowserAnswer & { session?: string }>('browser-request/' + pathId(request.id) + end, method, undefined, { 'X-Subset-Browser-Request': request.secret }, [409, 429]);
  return {
    async startSession(signal) {
      const nonce = linkNonce();
      if (!nonce) return false;
      history.replaceState(null, '', location.pathname + location.search);
      try {
        const opened = await api<{ session: string }>('session', 'POST', { nonce }, undefined, undefined, signal);
        if (!signal?.aborted) keep(opened.session);
      } catch { /* Already used links may still have a valid session. */ }
      return true;
    },
    access: () => api('access'),
    askBrowser: () => api('browser-request', 'POST', {}, undefined, [409, 429]),
    async browserAnswer(request) {
      const { session, ...answer } = await asked(request, 'GET');
      if (answer.state === 'yes') keep(session);
      return answer;
    },
    showAgain: (request) => asked(request, 'POST', '/show'),
    stopAsking: (request) => asked(request, 'DELETE'),
    browsers: () => api('browsers'),
    dropBrowsers: async (which) => (await (which === 'others' ? api<{ removed: string[] }>('browsers', 'DELETE', { confirmation: 'others' }) : api<{ removed: string[] }>('browsers/' + pathId(which), 'DELETE'))).removed,
    restoreBrowsers: async (ids) => (await api<{ restored: string[] }>('browsers/restore', 'POST', { ids })).restored,
  };
}
