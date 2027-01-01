# @subset.dev/local-access

Private, for the published Subset programs that serve a page on this computer (`@subset.dev/usage`, `@subset.dev/timer`). They bundle it. It decides who may open that page, and on which address.

| Import | What it does |
| --- | --- |
| `./session` | Checks the caller and serves the link and browser-request routes. |
| `./browser-client` | The page's half: it exchanges the link, asks for an Allow and keeps the page key. |
| `./opening-page` | Hands a one-time link to the browser through a private file and cleans it up. |
| `./links` | One-time codes for the links that the program itself opens or prints. |
| `./browsers` | "Use this browser": the browsers that are let in, and the requests of pages without a session. |
| `./confirm` | The window of the system in which the person allows a browser. |
| `./plain-name` | The first free https name of a list through Devroll, the hosts that are the page's, links of a running server, and the answer that clears a service worker of an earlier program. |
| `./state-files` | JSON files that are replaced in one step, readable only by their owner. |

A program brings its own values: its product name and the sentence that says what an allowed browser can do (`confirmBrowser`), its cookie name (`createBrowsers`, `cookieName`), its list of names (`attachFirstName`) and the import of `@devroll/dev/proxy/attach`, which stays a dependency of the published package. Each program controls the HTTP routes for its own data and actions.

## Rules

- No page gets a session without a one-time link of the program or an Allow in the system's window that shows the page's code.
- The page takes the link out of its address before it sends it. It stays out, also when no answer came.
- The tabs of one browser exchange one at a time, so a second tab sends the cookie and the page key of the first and stays the same browser. A tab waits three seconds for its turn and then goes on without it. Only the wait has a limit here; the time for the answer is the caller's to limit.
- A browser is named only when it says its own name: a brand such as "Google Chrome" in `Sec-CH-UA`, or its own form of the user agent. Several WebKit browsers send the same user agent as Safari. If the request only identifies the engine, the page says "This browser".
- Only digests are written to disk.
- A plain name counts only after Devroll has given it to this run. Until then the page's server refuses it; Devroll's own check on the name accepts a refusal.
- Every request for a service worker on the page's own hosts goes to `removesWorker` first. Another program can have had the address before and left one behind. No other answer clears the site's data.
- The next name of a list is used only while another program holds the one before, not after any other failure.

## Superfunctions

`authfn` signs people in to a service with accounts and a database. Here there is no account, only a browser on the same computer, so it is not used (looked at for SET-366). The https name comes from `@devroll/dev`, in the version that the program pins.
