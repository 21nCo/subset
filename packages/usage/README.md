# Subset Usage

See quotas, reset times, credit balances, spend and budgets for the accounts you use. The dashboard and CLI run on your computer. After `npm install -g subset.dev`, open the dashboard with `subset usage`, or get JSON with `subset usage status`. You can use `npx subset.dev usage …` without installing the launcher. An installed `@subset.dev/usage` package has the command `subset-usage` instead. See the [CLI guide](../usage-cli/README.md) to run this checkout or connect a local MCP host.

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

The steps for each provider are in `getKey` in `src/providers/<id>/info.ts`, and those for setting a variable in `src/providers/set-variable.ts`. The add-account form and [the CLI README](../usage-cli/README.md#get-the-keys) both show them.

## Add two accounts

1. Set the two keys where Subset runs, for example in `WORK_OPENROUTER_BILLING_KEY` and `PERSONAL_OPENROUTER_BILLING_KEY`. Use a separate key for each account. The variable name must contain the provider word between underscores. Vercel AI Gateway uses `AI_GATEWAY` for its gateway key and `VERCEL` for its separate team token.
2. Restart Subset after setting or changing a variable. Start it from the environment that has both variables. If you use an MCP host, restart its Usage server too.
3. In **Accounts**, choose **Add account**, then **OpenRouter**. Give the work account a name and enter `WORK_OPENROUTER_BILLING_KEY` in **Variable name**. For workspace budgets, also enter the workspace ID or short name. Choose **Check and add**.
4. Repeat with `PERSONAL_OPENROUTER_BILLING_KEY` and a different name. Enter variable names only. Keep the key values in your environment.

You can save up to **50 accounts in all**, with at most **20 in `codex-profiles.json`**. The eleven new providers are saved in `usage-accounts.json` beside `codex-profiles.json` (by default in `~/.config/subset/`). It stores variable names, account names and any required IDs. It has the form `{ "schemaVersion": 1, "accounts": [] }`. When using `SUBSET_USAGE_PROFILES_FILE`, the directory of that file determines where Subset looks for `usage-accounts.json`. Two profiles files in the same directory share one `usage-accounts.json`.

## Dashboard

- **Home** shows your providers, where spend was reported and which accounts need attention. **Running out** shows quota windows and other limits close to exhaustion, plus credit expiry when reported.
- **Spend** shows the amounts and billing periods each provider returned. The total includes only accounts with a known period. Open an account to see its source, last read, any missing figures, and the next time Subset can try after an error.
- **Accounts** lists the source and status for each account. Open an account to rename it or use Pin, Hide and Remove in its header. Hidden accounts still collect history and keep their pins. Choose Undo within ten seconds, or Show in Accounts, to restore one. The dashboard and the agent view exclude hidden accounts from totals. The dashboard keeps quota history in `usage-history.json` and daily balances and spend in `usage-measures.json`. History is local and covers up to eight days. You can clear it in **Settings**.
- OpenRouter and Vercel hosting supply daily spend. For other providers, daily spend is calculated from successive readings when possible. A gap can cover several days. Missing readings stay unknown.
- **Settings** lets you change automatic refresh and local sign-ins. The dashboard also lets you choose light, dark or system mode and a colour scheme. Appearance also offers Comfortable and Compact spacing.

## Local sign-ins

**Use local sign-ins** starts off. Turn it on in the dashboard to read the sign-ins already stored by Claude Code, Codex, Amp, Factory Droid, the Cursor app, Devin, Pi, OpenCode, omp and Hermes, and the Antigravity account email. Some of the usage endpoints are undocumented and can change. Turn the setting off to stop these reads and hide stored sign-in choices. Configured API keys, ChatGPT accounts connected through the browser, and saved quota snapshots work independently of this setting.

For a ChatGPT or Claude login stored in Pi, OpenCode, omp or Hermes, choose **ChatGPT** or **Claude** in setup and pick the stored sign-in. Choose **OpenCode** for a stored OpenCode Go login. When two tools are known to use the same login, they can share one card.

## ChatGPT accounts and banked resets

Choose **ChatGPT** in **Add account** to use your current Codex sign-in or connect another through your browser. Codex keeps the new sign-in in a separate home. If you manage Codex homes yourself, use a different `CODEX_HOME` for each account and sign in to each one through Codex.

Open the resets dialog to see banked resets and their expiry dates when reported. **Use a reset…** asks you to confirm before it uses the available reset that expires first.

## Claude and Antigravity collectors

In **Accounts**, choose **Add account**, then **Claude** or **Antigravity**. Give the account a distinct name. For Claude, choose the default sign-in or enter the folder for another sign-in. Open the account to find its collector setup.

Choose **Install collector** in the account's details. Subset backs up the CLI's `settings.json` and keeps running your previous status line. Open a new CLI session after installation. Use **Uninstall** to restore the previous status line if the collector is still installed.

For manual setup, copy the **status line JSON** from the account's **Manual setup** section into the CLI's `settings.json`. Use the generated command exactly as shown, including any quotes. To keep a separate status-line command, use the wrapper script shown there.

For several Claude Code accounts, start each one with its own [`CLAUDE_CONFIG_DIR`](https://code.claude.com/docs/en/env-vars) and use that directory when adding the account. The default is `~/.claude` when the variable is unset. Antigravity has one shared settings file, so it can collect for one account at a time.

Claude's status line reports five-hour and weekly usage for Pro and Max. Antigravity's status line reports the quota left and the reset time for each bucket. The dashboard shows the time of the last snapshot. To collect a new one, get a response in the CLI for that account.

## Cursor team accounts

Set a team Admin API key in the environment that starts Subset, for example under `CURSOR_WORK_TEAM_KEY`, and restart Subset. In **Add account**, choose **Cursor team**. Enter the variable name and the member ID beginning with `user_`. You can use the same variable for another member of the same team. For a different team, use its own key. [Cursor team Admin API](https://cursor.com/docs/account/teams/admin-api)

## Superfunctions packages

Usage uses `@devfn/proxy@0.3.0` for its local address and `@mcpfn/core@0.0.7` for MCP. The MCP tests use `@mcpfn/testing@0.0.5`. We checked `@plugfn/core@0.3.2`, which needs a database adapter, an auth provider and an encryption key, and `@plugfn/providers@0.0.5`, which covers none of the eleven new providers. Usage uses environment variables for those accounts.
