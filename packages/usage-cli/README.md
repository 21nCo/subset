# Subset Usage CLI

Track quota, reset times, balances and spend from a dashboard on your computer. Get the same status as JSON or connect a local MCP host. The dashboard listens only on `127.0.0.1`. Usage sends nothing to Subset.

## Use

Requires Node.js 22.13 or later.

```sh
npm install -g subset.dev
subset usage
subset usage status
```

`npx subset.dev usage …` works without installing the launcher. If you installed `@subset.dev/usage` itself, its command is `subset-usage`: run that wherever this page says `subset usage`.

To use the provider support in this checkout, run `npm run build:usage` from the repository root with dependencies installed. Then run one of these commands from the same folder.

```sh
node packages/usage-cli/dist/cli.mjs serve
node packages/usage-cli/dist/cli.mjs status
```

| Command | What it does |
| --- | --- |
| `subset usage serve` | Opens the dashboard. Use `--no-open` to print a one-time link instead, or `--port <n>` to pick a port. The default is 4174 or the next free port. Ctrl-C stops it. |
| `subset usage status` | Prints usage as JSON and exits. It saves neither accounts nor history. |
| `subset usage mcp` | Runs a read-only MCP server over stdin and stdout. |
| `subset usage collect --account <id>` | Saves a Claude Code or Antigravity quota snapshot from a status line. Installed collectors call it for you. |
| `subset usage --help` and `subset usage --version` | Show help and the installed version. |

## Providers

| Provider | What Usage shows | Smallest key or sign-in | Live check |
| --- | --- | --- | --- |
| ChatGPT (`codex-chatgpt`) | Quota, reset times and banked resets when reported. | A ChatGPT sign-in in Codex. Use a separate Codex home for each account. | — |
| Claude Code (`claude-code`) | Pro or Max quota from the status line. The optional live read can also show weekly limits for individual models. | A Claude Code sign-in. Use a separate `CLAUDE_CONFIG_DIR` for each account. | — |
| Antigravity CLI (`antigravity`) | Quota and reset times by bucket, from the status line. | An Antigravity CLI sign-in. | — |
| Cursor team (`cursor`) | Current-cycle spend, included usage and any reported cap for one member. | A team Admin API key and the exact member ID. | — |
| Cursor app (`cursor-local`) | Personal plan, quota, included and bonus usage, on-demand and team spend, and credit grants when reported. | The Cursor app sign-in, with **Use local sign-ins** on. | — |
| Factory Droid (`factory-droid`) | Five-hour, weekly and monthly limits and any extra usage balance. | A Factory API key or the Droid sign-in, with **Use local sign-ins** on for the latter. | — |
| Amp (`amp`) | Credit balance and Amp Free left today. | The Amp CLI sign-in or an Amp API key. | — |
| Devin (`devin`) | Daily and weekly quota. | A Devin API key or the Devin CLI sign-in, with **Use local sign-ins** on for the latter. | — |
| Pi (`pi`) | ChatGPT or Claude quota from a saved login. | The saved login, with **Use local sign-ins** on. | — |
| OpenCode (`opencode`) | ChatGPT or Claude quota. For OpenCode Go, rolling, weekly and monthly quota and resets. | The saved login, with **Use local sign-ins** on. | OpenCode Go at `https://opencode.ai/inference/go/v1/usage` is not yet verified live. |
| omp (`omp`) | ChatGPT or Claude quota from a saved login. | The saved login, with **Use local sign-ins** on. | — |
| Hermes (`hermes`) | ChatGPT or Claude quota from a saved login. | The saved login, with **Use local sign-ins** on. | — |
| OpenRouter (`openrouter`) | Calculated credit and grant balances. Spend covers completed UTC days this month. Workspace budgets show limits. An ordinary key can show its own budgets and free-model quota. | A management key with **Billing: Read Only**. Add **Activity: Read Only** for spend and **Budgets: Read Only** plus the workspace ID or short name for budgets. An ordinary key can spend credit. | Verified live for one account. A second account is not yet verified live. |
| Vercel AI Gateway (`vercel-ai-gateway`) | Credit balance and any token-pass allowance and quota. With a second key, active budgets and their reported spend. | An AI Gateway key, which can spend credit. For budgets, add a separate Vercel access token and the team ID. The token can write to the team. Vercel has no read-only token. | Verified live. |
| Vercel hosting (`vercel`) | Billed spend for the latest billing period returned, through the last completed day reported in Los Angeles time. | A Vercel team token and team ID. Vercel has no read-only token. The token can write to the team. A project token cannot read billing. | Verified live. |
| xAI (`xai`) | Prepaid credit, monthly invoice preview, prepaid portion when reported, and the postpaid spending limit. | A management key and team ID. No read-only key is confirmed. The key can buy credit, change the spending limit, payment method and billing address, and manage API keys. | not yet verified live |
| Depot (`depot`) | Credit balance, estimated current-period spend, amount due after credit, and yearly contract usage when available. | An organization token. It can also create, change and delete projects; Depot has no read-only organization token. The organization must be billed through Stripe. | Verified live. |
| boat.dev (`boat`) | Wallet balance, included machine hours and list-price spend. A personal account is read by default. | A key with only `account.read`. For an organization, enter its `team_` ID. Organization spend needs an owner or admin. | Verified live. |
| Instabox (`instabox`) | Credits and earliest expiry, spend, included usage and any reported budget amount left. | A key with only `images:read` or only `machines:read`. | Verified live. |
| DigitalOcean (`digitalocean`) | Prepaid, trial and wallet balances, trial expiry, month-to-date spend and account spend alerts. Alerts send a message. | A token with only `billing:read`. | Verified live. |
| Railway (`railway`) | Workspace plan and, when billing access allows it, whether a hard limit has blocked use. Credit, spend and limit amounts are unknown until the units are confirmed. | A workspace token and workspace ID. The token can change everything in the workspace. Railway has no read-only workspace token. | Verified live. |
| Gamma (`gamma`) | Credits remaining and plan. | An API key, which can also make documents and use credits. Gamma has no read-only key. | Verified live. |
| Manus (`manus`) | Total credits, credit breakdown, monthly Pro credits, current period end, and refresh limit and time when reported. | An API key with full account access. Manus has no read-only key. | Verified live. |

For Vercel AI Gateway budgets, use a team role that can view budgets. Contributors cannot read them. Vercel hosting charges require Owner, Member, Developer, Security, Billing or Enterprise Viewer. OpenRouter organization keys must be made by an organization admin.

## Get the keys

Make the key at the provider, then paste it in **Add account** and choose **Check and add**. Subset asks the provider first, and then keeps the key in the key store of your computer: the Keychain on a Mac, Credential Manager on Windows, the desktop's secret service on Linux. It is never written to a file, and the page never gets it back. The account's window replaces or removes it.

`status`, `mcp` and the dashboard read the same key store. macOS can ask once whether Node.js may use it, and again after an update of Node.js. On a Mac, any program that runs with the same Node.js can read these keys without a question.

You can keep a key in an environment variable instead, under **Advanced** in the form. A computer without a key store, such as a server without a desktop, needs that. An account that uses a variable goes on working, and its window can copy the key to the key store. On Windows, stop Subset, add the variable under **Edit environment variables for your account** in the Start menu, and start Subset again from a new terminal.

### Set the variable

1. If Subset is running, stop it with Ctrl-C in its terminal. In that terminal, run `read -rs OPENROUTER_BILLING_KEY && export OPENROUTER_BILLING_KEY`
2. Paste the key and press Enter. Nothing is shown, and the variable lives only in this terminal.
3. Start Subset again from this terminal. Enter the variable name in the form.

### OpenRouter

[Make the key](https://openrouter.ai/settings/management-keys). Suggested variable: `OPENROUTER_BILLING_KEY`.

1. Open Management API Keys, click New key, and set a name and expiration.
2. Under Access level choose Custom. Set Billing, Activity and Budgets to Read Only, and leave the rest at None.
3. Create the key and copy it right away. It is shown only once.
4. Optional, for budgets: open the workspace’s Settings. Its short name is in the address, after /workspaces/.

### Vercel AI Gateway

[Make the key](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys). Suggested variable: `AI_GATEWAY_API_KEY` and `VERCEL_TOKEN`.

1. Open AI Gateway API Keys for your team, click Create key, name it and copy it. It is shown only once.
2. Optional, for budgets: at vercel.com/account/tokens name a token. Under Scope pick your team, then All Projects.
3. Choose an expiration for that token, select Create and copy it.
4. For budgets, also copy the Team ID, which starts with team_, from the team’s Settings under General.

### Vercel

[Make the key](https://vercel.com/account/tokens). Suggested variable: `VERCEL_TOKEN`.

1. Open Account Tokens and enter a token name.
2. Open Scope, pick your team, then All Projects. A token for one project cannot read billing.
3. Choose an expiration, select Create and copy the token. It is shown only once.
4. Copy the Team ID, which starts with team_, from the team’s Settings under General.

### xAI

[Make the key](https://console.x.ai/team/default/settings/management-keys). Suggested variable: `XAI_MANAGEMENT_KEY`.

1. In the console open Settings, then Management keys. Click Create management key and enter a name.
2. Give it access to Billing, at the lowest level that can read. Leave every other group at No access.
3. Create the key and copy it right away.
4. Copy the Team ID from console.x.ai/team/default/settings/team.

### Depot

[Make the key](https://depot.dev/orgs/_/settings). Suggested variable: `DEPOT_ORG_TOKEN`.

1. Open your Organization Settings in the Depot dashboard.
2. Under API Tokens, enter a description and click Create token. A project token does not work here.
3. Copy the token right away. You cannot see it again.

### boat.dev

[Make the key](https://boat.dev/dashboard?tab=api-keys). Suggested variable: `BOAT_USAGE_KEY`.

1. Open the API Keys tab in the dashboard with Personal selected.
2. Create a key, set its expiry, and allow only the action account.read.
3. Copy the key right away. It is shown only once.
4. Optional, for an organization: run boat org list and copy the ID that starts with team_.

### Instabox

[Make the key](https://dashboard.instabox.sh/api-keys). Suggested variable: `INSTABOX_USAGE_KEY`.

1. In the dashboard sidebar select the workspace to read, then API keys, then Create Key.
2. Choose Restricted and select only the scope images:read.
3. Create the key and copy it right away. It is shown only once.

### DigitalOcean

[Make the key](https://cloud.digitalocean.com/account/api/tokens). Suggested variable: `DIGITALOCEAN_BILLING_TOKEN`.

1. Under Personal access tokens, click Generate New Token.
2. Enter a name, choose an expiration, and under Scopes choose Custom Scopes.
3. Select only the billing scope billing:read.
4. Click Generate Token and copy it right away. It is shown only once.

### Railway

[Make the key](https://railway.com/account/tokens). Suggested variable: `RAILWAY_WORKSPACE_TOKEN`.

1. On the Tokens page of your account settings, enter a name under New Token.
2. Under Workspace select your workspace. Do not leave No workspace selected.
3. Click Create and copy the token.
4. Copy the workspace ID: press Cmd or Ctrl + K in Railway and choose Copy Active Workspace ID, or run railway whoami --json.

### Gamma

[Make the key](https://gamma.app/settings/api-keys). Suggested variable: `GAMMA_API_KEY`.

1. Open Settings in the sidebar. Under Personal, click My API keys.
2. Click Create API key and copy it right away.

### Manus

[Make the key](https://manus.im/app#settings/developers). Suggested variable: `MANUS_API_KEY`.

1. Open the Developers settings in the Manus web app.
2. Click Create API Key and give it a name.
3. Copy the key right away. It is shown only once.

## Add two accounts

1. Make a key for each account.
2. In **Accounts**, choose **Add account**, then **OpenRouter**. Give the work account a name, paste its key and choose **Check and add**. For workspace budgets, also enter the workspace ID or short name.
3. Repeat with the other key and a different name.

With variables, use one for each account, for example `WORK_OPENROUTER_BILLING_KEY` and `PERSONAL_OPENROUTER_BILLING_KEY`. The name must contain the provider word between underscores. Vercel AI Gateway uses `AI_GATEWAY` for its gateway key and `VERCEL` for its separate team token. Restart Subset after setting or changing a variable, and an MCP host's Usage server too.

You can save up to **50 accounts in all**, with at most **20 in `codex-profiles.json`**. The eleven new providers are saved in `usage-accounts.json` beside `codex-profiles.json` (by default in `~/.config/subset/`). It stores variable names, account names, any required IDs and, for a key in the key store, a reference that is no use without that store. It has the form `{ "schemaVersion": 1, "accounts": [] }`. When using `SUBSET_USAGE_PROFILES_FILE`, the directory of that file determines where Subset looks for `usage-accounts.json`. Two profiles files in the same directory share one `usage-accounts.json`.

## Refresh and history

A running server reuses a successful read for the provider's normal interval.

| Provider | Normal interval |
| --- | --- |
| ChatGPT | 30 seconds |
| Cursor team, Factory Droid, Amp, Devin | 1 minute |
| Cursor app, Pi, OpenCode, omp, Hermes | 2 minutes |
| Claude Code live usage, OpenRouter, Vercel AI Gateway, boat.dev, Manus | 5 minutes |
| Instabox | 10 minutes |
| xAI, DigitalOcean, Railway, Gamma | 15 minutes |
| Depot | 30 minutes |
| Vercel hosting | 6 hours |

Antigravity and Claude status-line snapshots are loaded from disk on each read. A reading counts as stale after twice its normal interval, with a minimum of five minutes.

- After a rate limit (HTTP 429), Subset waits as long as the provider says, up to 24 hours. It waits five minutes if the reply gives no readable time. A readable `Retry-After` on another failed reply also applies, up to 24 hours.
- After a refused key, Subset waits ten minutes. It waits one minute for a refused sign-in when it cannot see the sign-in change. This includes Codex, Claude Code and Amp without a key variable. A refused second Vercel AI Gateway key pauses budget checks for ten minutes while gateway reads continue.
- After any other failure, Subset waits one minute or the normal interval if shorter.

When a read fails, the last good values can stay visible with their original time and an error. Values from a refused key are not current. If you turn off local sign-ins or the account is signed out or missing its key, the earlier figures go away. Refresh respects the wait. The next try is an earliest time, and a read happens when requested. Restarting the server clears the wait. Each `subset usage status` starts with a fresh read.

While the dashboard is open, it records quota percentages in `usage-history.json` and daily balances and spend in `usage-measures.json`. It keeps up to eight days. OpenRouter and Vercel hosting supply daily spend. Other spend is calculated from successive readings when possible. A missing day means there was no reading for it. Hidden accounts are still read and recorded.

## Address

Starting in Usage 0.5.0, `subset usage serve` uses Devroll for `https://usage.localhost`. Update any bookmarks for `https://subset-usage.localhost`. The address `http://subset-usage.localhost` with a port shows a page that names the new one. The first time it runs in a terminal, Devroll may ask to set up its proxy, use local port 443 and trust a certificate authority kept on this computer. If you want to run setup later, use `npx devroll dev setup`. [Devroll proxy](https://www.npmjs.com/package/@devroll/dev)

Devroll’s shared proxy keeps running after Usage stops so other local apps can still use it, and `npx devroll dev proxy restart` stops it once no routes are in use.

Use the address the dashboard prints.

| Address | When |
| --- | --- |
| `https://usage.localhost` | Devroll is set up. |
| `https://subset-usage.localhost` | Another program holds `usage.localhost`. The start says so. |
| `https://usage.localhost:8443` | Devroll uses its own port because port 443 does not reach its proxy. |
| `http://127.0.0.1:4174` | Devroll cannot supply an `https` name. |

The one-time link that opens the dashboard shows the `https` address when there is one, and otherwise `http://127.0.0.1` with the dashboard's port.

The server accepts only the name that this start got, `127.0.0.1` and `localhost`, each with its own origin. Browsers keep the view settings (such as appearance and sorting) per address, so they start from their defaults at a new one. `status`, `mcp` and `collect` do not use Devroll.

## Browsers

`subset usage` opens the dashboard in your default browser on macOS. On Linux, Usage tries to open the browser and also prints a one-time link. Open the printed link if the browser does not open the dashboard. On Windows, open the printed link to sign in. A browser that opens the plain address without a session shows **Use this browser**. Your computer then asks in a window of its own, with the same four-digit code as the page. A browser is named only when it says its own name; otherwise the page says **This browser** and Settings says **Unnamed browser**. **Settings, Browsers** lists the allowed browsers and removes them; a removed one is out at once.

An allowed browser has to ask again after Usage stops. Nothing about it is written to disk.

Over SSH or on Linux without `zenity` or `kdialog`, run `subset usage serve --no-open` and open the link it prints in that browser. This also works while Usage is running. On Windows, stop Usage if it is running, then start it again with `subset usage serve --no-open` and open the new one-time link.

## Start when you log in

On a Mac, **Settings, Refresh** has a switch for this. It is off until you turn it on. It needs an installed `@subset.dev/usage` (`npm install -g @subset.dev/usage`, then `subset-usage`), because a program run through `npx` or `subset usage` can be cleaned up. It writes `~/Library/LaunchAgents/dev.subset.usage.plist` and a small program named `Subset Usage` in the data folder, opens no browser, and starts Usage at your next login. A program started this way does not see the variables of your terminal, so copy those keys to the Keychain first. Turning it off removes both files.

## MCP server

Use this stdio configuration in a host that supports MCP.

```json
{ "mcpServers": { "subset-usage": { "command": "npx", "args": ["-y", "subset.dev", "usage", "mcp"] } } }
```

To use this checkout, set the command to `node` and the arguments to the absolute path of `packages/usage-cli/dist/cli.mjs` and `mcp`.

- `usage_status` returns schema-version-1 JSON and a text summary. Pass the provider ID from the table to filter the result. The JSON includes hidden and pinned accounts. The text omits hidden accounts and gives the count.
- `usage_history` returns quota history and any daily balances and spend saved by the dashboard. Pass `hours` from 1 to 168 (default 48), and optionally an `accountId` from `usage_status`.
- In hosts with MCP Apps, `usage_status` also offers a read-only dashboard view with manual refresh and history. Host-specific behavior still needs verification.

## Local files and permissions

- `codex-profiles.json` and `usage-preferences.json` live beside `usage-accounts.json`. Use `SUBSET_USAGE_PROFILES_FILE` to select a different profiles file. `SUBSET_CODEX_PROFILES_FILE` is also accepted for older setups.
- Managed Codex homes, quota snapshots, collector files and history live in `~/.local/share/subset/` by default. Set `SUBSET_USAGE_DATA_DIR` to change it.
- **Use local sign-ins** starts off. Turn it on in the dashboard to read the sign-ins stored by Claude Code, Codex, Amp, Factory Droid, the Cursor app, Devin, Pi, OpenCode, omp and Hermes, and the Antigravity account email. Some usage endpoints are undocumented and can change. Configured keys, ChatGPT accounts connected through the browser, and saved quota snapshots work independently of this setting.
- Installing a collector edits the CLI's settings only when you ask. It keeps a backup and continues to run your previous status line. Collectors require macOS or Linux. Reading the Cursor app sign-in is unavailable on Windows.
- If the dashboard has lost its session on Windows, stop Usage and start it again, then open the new one-time link. On macOS or Linux, choose **Use this browser** or run the command you started it with again. On macOS it opens the dashboard in your default browser. On Linux, open the printed link if the browser does not open the dashboard. The page names `subset usage` or `subset-usage`. With npx, run `npx subset.dev usage`. On macOS and Linux, you can reconnect to an already running server with the same settings. To start it with a different environment or different options, stop the running server first.

## Superfunctions packages

Usage uses `@devroll/dev@0.2.0` for its local address and `@mcpfn/core@0.0.7` for MCP. The MCP tests use `@mcpfn/testing@0.0.5`. We checked `@plugfn/core@0.3.2`, which needs a database adapter, an auth provider and an encryption key, and `@plugfn/providers@0.0.5`, which covers none of the eleven new providers. Pasted keys go through `@secfn/keychain@0.1.0`, which is bundled and loads the optional `@napi-rs/keyring`.
