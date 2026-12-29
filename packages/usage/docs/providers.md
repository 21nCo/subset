# Providers, measures and contracts of Subset Usage

This file is the source for the readers, the stored accounts, the status and the screens of Subset Usage. Section 1 says what each provider gives and with which key. Section 2 holds the types and rules that the code follows. Objective and scope: [SET-346](https://linear.app/21n/issue/SET-346).

"Not yet verified live" holds for all eleven new providers until SET-347 has read each with a real account.

## 1. Provider table

All pages were read on 28 December 2026. "Not said" means that the official page does not say it.

### Addresses, keys and limits

| Provider | Address | Key, smallest one that works | Limit on calls | Page |
| -- | -- | -- | -- | -- |
| OpenRouter | `https://openrouter.ai/api/v1`: `GET /credits`, `/activity`, `/workspaces/{id or short name}/budgets`, `/key` | custom management key, **Billing: Read Only**; Activity and Budgets: Read Only as extras; for budgets also the workspace ID or short name | per minute and IP address, number not said; sends `Retry-After`; its reset header is in milliseconds | [credits](https://openrouter.ai/docs/api/api-reference/credits/get-credits), [keys](https://openrouter.ai/docs/guides/overview/auth/fine-grained-management-keys) |
| Vercel AI Gateway | `GET https://ai-gateway.vercel.sh/v1/credits`; `GET https://api.vercel.com/ai-gateway/budgets/list` | AI Gateway key; for budgets a Vercel access token. **No read-only key** | not said | [credits](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance), [budgets](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets) |
| Vercel hosting | `GET https://api.vercel.com/v1/billing/charges` | Vercel team token. **No read-only key** | per team, number not said; `X-RateLimit-Reset`, a Unix time in seconds; 503 with `Retry-After` | [charges](https://vercel.com/docs/rest-api/billing/list-focus-billing-charges) |
| xAI | `https://management-api.x.ai/v1/billing/teams/{team}/…` | management key and team ID. **No read-only key named**; such keys carry `acls`, so a limited one may be possible | not said | [billing](https://docs.x.ai/developers/rest-api-reference/management/billing) |
| Depot | `POST https://api.depot.dev/depot.core.v1.CreditService/GetCreditBalance` for the credit; `…/depot.core.v1.BillingService/…` for spend and contract | organization token, for all three. **No read-only key** | not said | [credit](https://buf.build/depot/api/docs/main:depot.core.v1#depot.core.v1.CreditService), [announcement](https://depot.dev/changelog/2026-11-19-billing-spend-api), [fields](https://buf.build/depot/api/docs/main:depot.core.v1#depot.core.v1.BillingService), [token](https://depot.dev/docs/api/authentication) |
| boat.dev | `GET https://boat.dev/api/v1/limits`, `/spend` | key with only `account.read` | 10,000 a minute per IP address | [limits](https://docs.boat.dev/api/reference/account/get-boat-limits), [scopes](https://docs.boat.dev/api-keys/scopes) |
| Instabox | `GET https://api.instabox.sh/v1/usage` | key with only `images:read` or `machines:read` | not said for this call | [billing](https://instabox.sh/docs/account/billing.md), [keys](https://instabox.sh/docs/security/api-keys) |
| DigitalOcean | `https://api.digitalocean.com/v2/customers/my/balance`, `/v2/billing/my/wallets`, `/v2/billing/my/spend_alerts` | token with only `billing:read` | 5,000 an hour (`ratelimit-reset`, a Unix time in seconds), 250 a minute | [billing](https://docs.digitalocean.com/reference/api/reference/billing/), [scopes](https://docs.digitalocean.com/reference/api/scopes/) |
| Railway | `POST https://backboard.railway.com/graphql/v2` | workspace token and workspace ID. **No read-only token** | 100, 1,000 or 10,000 an hour by plan | [API](https://docs.railway.com/integrations/api) |
| Gamma | `GET https://public-api.gamma.app/v1.0/me` | API key. **No read-only key** | 429 exists, number not said | [me](https://developers.gamma.app/workspace/get-me) |
| Manus | `GET https://api.manus.ai/v2/usage.availableCredits` | API key. **No read-only key** | not listed for this call; all keys of one user share a count | [credits](https://open.manus.ai/docs/v2/usage.availableCredits) |

For DigitalOcean the fields come from its own published API description on GitHub, which the reference pages are made from. For Railway they come from the schema that its address publishes.

### Fields for each measure

| Provider | Credit | Expiry | Spend | Budget or cap | Plan or quota |
| -- | -- | -- | -- | -- | -- |
| OpenRouter | `total_credits` − `total_usage` (worked out); `grant_credits`, `grant_usage` | not said | sum of `usage` in `/activity`, completed UTC days of this month | `limit_usd`, `reset_interval`, without the used amount. An ordinary key gives `budgets[]` with `limit_usd`, `spend_usd`, `remaining_usd` for itself; `limit` and `limit_remaining` say the same limit again and are not used | `free_model_daily_requests` |
| Vercel AI Gateway | `balance` | not said | `total_used` is for the whole life; not shown | `limitAmount`, `currentSpend`, `refreshPeriod`, `scopeType` | `token_pass.window` (can be `null`), `token_pass.remaining`, `token_pass.resets_at` |
| Vercel hosting | not offered | – | sum of `BilledCost` for the latest `BillingPeriodStart`–`BillingPeriodEnd`; whole days, Los Angeles time | not offered by the API (only the Vercel CLI, beta) | not offered by the API |
| xAI | `prepaid/balance` → `total.val`, cents, **negative = credit left** | not said | `postpaid/invoice/preview` → `coreInvoice.totalWithCorr.val`, `billingCycle` | `postpaid/spending-limits` → `spendingLimits.effectiveSl.val`, the limit at which the API stops | not offered |
| Depot | `GetCreditBalance` → `remaining_credit_minor` in the smallest unit of `currency`, `observed_at`; always there, zero can hide a debt | not said | `GetSpendHistory` → `upcoming.total`, `amountDue`, `periodStart`, `periodEnd` (estimate) | only in the dashboard | yearly contract: `usageBucketValue`, `remainingCredit` (can be negative), `end_date`, a day that counts as a whole |
| boat.dev | `wallet.balanceDollars`, can be negative or `null` | wallet money stays, no date | `/spend` → `dollars`, `since`, `until` | no dollar cap on a personal account | `planIncluded.vmHours`, `vmHoursRemaining`, `periodEnd` |
| Instabox | `cost.creditsUSD` | `cost.creditsExpireAt` (earliest) | `cost.costUSD`, `periodStart`, `periodEnd`, `ratedUntil` | `cost.remainingUSD` (what is left; also 0 when there is no limit; the cap is not in the answer), `cost.spendLimit` (there only while machines are refused) | `cost.allowanceUSD`, `cost.creditRemainingUSD` |
| DigitalOcean | `account_prepaid_balance`, `trial_credit.balance`, `wallets[].balance` | `trial_credit.expires_at` (earliest) | `month_to_date_usage`, `generated_at`; no start and end | `threshold_amount` of an account alert (message only) | not offered |
| Railway | `customer.creditBalance`, `remainingUsageCreditBalance` | not said | `customer.currentUsage`, `billingPeriod` (can be behind) | `usageLimit.softLimit`, `hardLimit`, `isOverLimit`; agent, a query of its own (`agentUsage`): `hardLimitCents`, `totalUsedCents` | `workspace.plan`; `customer.isTrialing`, `customer.trialDaysRemaining` |
| Gamma | `creditsRemaining`; absent means unknown | not said | not offered | not offered | `planTier` |
| Manus | `total_credits`; parts are separate | not said | credits only, not money | not offered | `pro_monthly_credits`, `current_period_end`, `next_refresh_time` |
| OpenCode Go | – | – | – | – | `usage.rolling`, `weekly`, `monthly`: `percent`, `resetsAt`, `status` |

Open points only a live read can settle:

- Railway: the unit of the money fields, and whether a workspace token may read `customer`. **Until SET-347 has settled the unit, credit, spend and limits count as missing with the reason `unknown`.** The plan name is there from the start. So is `isOverLimit`, with the rule for "Blocked", when the token may read `customer`. Neither needs a unit. Then the amounts are switched on in `providers/railway/`, on card SET-357, which stays open for that.
- Railway: which limit `isOverLimit` means. boat.dev: whether `canStart` also turns `false` for a short start limit.
- Depot: what it answers for an organization without a yearly contract; whether contract credit and posted credit overlap; whether zeros are really left out.
- Vercel hosting: whether AI Gateway use is also in the charges.
- xAI: which role may make a management key, whether the key can be limited, and whether `totalWithCorr` includes the prepaid part.

### Keys that can do more than read

The setup says what else a key can do. `request` also refuses every call that an adapter does not declare, see "Adapter". That limits what Subset does with a key, not what the key can do.

| Provider | What the key can also do |
| -- | -- |
| OpenRouter | an ordinary key can spend credit. A management key with Billing: Read Only cannot |
| Vercel AI Gateway | spend credits. The token for budgets can also write to the team |
| Vercel hosting | write to the whole team. A token for one project cannot read billing |
| xAI | buy prepaid credit with the stored payment method, change the spending limit, the payment method and the billing address, and manage the team's API keys |
| Depot | create, change and delete projects, run builds, and push and pull images, as [Depot's page about its tokens](https://depot.dev/docs/api/authentication) says. The page where a token is made offers no read-only organization token |
| Railway | everything in the workspace. A viewer permission exists only for sign-in through a registered app |
| Gamma | make documents and use credits |
| Manus | full access to the account |

Paid plan or special role:

- Depot answers only for organizations billed through Stripe; spend and contract only in US dollars. `GetContractUsage` needs a yearly contract, the credit balance does not. Only the organization's token is supported here.
- boat.dev `/spend` in an organization needs an owner or admin.
- An OpenRouter organization key must be made by an organization admin.
- A Vercel Contributor cannot see gateway budgets. Hosting charges need the role Owner, Member, Developer, Security, Billing or Enterprise Viewer.

## 2. Contracts

The contracts become fixed once OpenRouter (SET-352) has gone through the whole path. Until then one correction is allowed, and it changes this file too.

### Provider IDs and setup fields

`USAGE_PROVIDERS` in `packages/usage/src/index.ts` gets these eleven IDs in SET-349, after the twelve present ones: `openrouter`, `vercel-ai-gateway`, `vercel`, `xai`, `depot`, `boat`, `instabox`, `digitalocean`, `railway`, `gamma`, `manus`. The type, the status check and the provider list of the MCP tool come from that list.

These are the values of `info.ts`. `signIn` is `env-key` for all eleven, and `mark` is the provider's ID.

| ID | Name | Category | Key slot | Suggested variable | Words the name must contain | Required |
| -- | -- | -- | -- | -- | -- | -- |
| `openrouter` | OpenRouter | `ai` | `key` | `OPENROUTER_BILLING_KEY` | `OPENROUTER` | yes |
| `vercel-ai-gateway` | Vercel AI Gateway | `ai` | `gateway` | `AI_GATEWAY_API_KEY` | `AI_GATEWAY` | yes |
| | | | `team` | `VERCEL_TOKEN` | `VERCEL` | no |
| `vercel` | Vercel | `hosting` | `team` | `VERCEL_TOKEN` | `VERCEL` | yes |
| `xai` | xAI | `ai` | `management` | `XAI_MANAGEMENT_KEY` | `XAI` | yes |
| `depot` | Depot | `sandbox` | `org` | `DEPOT_ORG_TOKEN` | `DEPOT` | yes |
| `boat` | boat.dev | `sandbox` | `key` | `BOAT_USAGE_KEY` | `BOAT` | yes |
| `instabox` | Instabox | `sandbox` | `key` | `INSTABOX_USAGE_KEY` | `INSTABOX` | yes |
| `digitalocean` | DigitalOcean | `hosting` | `token` | `DIGITALOCEAN_BILLING_TOKEN` | `DIGITALOCEAN` | yes |
| `railway` | Railway | `hosting` | `workspace` | `RAILWAY_WORKSPACE_TOKEN` | `RAILWAY` | yes |
| `gamma` | Gamma | `saas` | `key` | `GAMMA_API_KEY` | `GAMMA` | yes |
| `manus` | Manus | `saas` | `key` | `MANUS_API_KEY` | `MANUS` | yes |

- The words are whole words between underscores, as in the present check (`credentialEnvAllowed`): `WORK_OPENROUTER_KEY` is allowed, `GITHUB_TOKEN` is refused for everyone. This stops a key from going to the wrong company.
- The gateway slot needs `AI_GATEWAY`. A name that only holds `VERCEL`, such as `VERCEL_TOKEN`, is refused there, so that a team token never goes to the gateway. Both Vercel team slots require `VERCEL` and reject names containing `AI_GATEWAY`, including `VERCEL_AI_GATEWAY_API_KEY`. If both variables resolve to the same key after trimming, no request is sent.

| ID | Team, organization or workspace ID | Pattern | Required |
| -- | -- | -- | -- |
| `openrouter` | Workspace ID or short name, for budgets | `^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$` | no |
| `vercel-ai-gateway` | Team ID, for budgets | `^team_[A-Za-z0-9]{1,64}$` | no |
| `vercel` | Team ID | `^team_[A-Za-z0-9]{1,64}$` | yes |
| `xai` | Team ID | `^[A-Za-z0-9-]{1,64}$` | yes |
| `boat` | Organization ID | `^(personal\|team_[A-Za-z0-9_-]{1,64})$` | no; `personal` when none is set |
| `railway` | Workspace ID | `^[A-Za-z0-9-]{1,64}$` | yes |
| the others | none | – | – |

The page of boat.dev names organization IDs as `team_…`. An organization's name is not accepted, because two organizations can have the same one. The backslash in the table only keeps the table together; the pattern has a plain `|`. The patterns for xAI and Railway are wider than the examples on their pages, because the pages do not promise a form.

| ID | `alsoAllows`: what the setup says about the key |
| -- | -- |
| `openrouter` | An ordinary key can spend your credit. Better: a management key with Billing: Read Only. |
| `vercel-ai-gateway`, `gateway` | This key can also spend your gateway credit. |
| `vercel-ai-gateway`, `team`, and `vercel` | This token can also change things in the whole team. Vercel has no read-only token. |
| `xai` | This key can buy credit, change the spending limit and the payment method, and manage API keys. |
| `depot` | This token shows credit, spend and contract. It can also create, change and delete projects. Depot has no read-only organization token. |
| `boat` | Give the key only `account.read`. It can then change nothing. |
| `instabox` | Give the key only `images:read`. It can then change nothing. |
| `digitalocean` | Give the token only `billing:read`. It can then change nothing. |
| `railway` | This token can also change everything in the workspace. Railway has no read-only token. |
| `gamma` | This key can also make documents and use credits. |
| `manus` | This key has full access to the account. |

| ID | quota | credit | spend | budget | entitlement |
| -- | -- | -- | -- | -- | -- |
| `openrouter` | part | yes | part | part | no |
| `vercel-ai-gateway` | part | yes | no | part | part |
| `vercel` | no | no | yes | no | no |
| `xai` | no | yes | yes | yes | no |
| `depot` | no | yes | part | no | part |
| `boat` | no | yes | yes | no | yes |
| `instabox` | no | yes | yes | part | yes |
| `digitalocean` | no | yes | yes | part | no |
| `railway` | no | yes | yes | yes | yes |
| `gamma` | no | yes | no | no | yes |
| `manus` | no | yes | no | no | yes |

### Adapter

```ts
type Slot = string;
interface ProviderInfo {            // catalog.ts, safe for the browser
  id: UsageProvider; name: string; mark: string;
  category: 'coding' | 'sandbox' | 'hosting' | 'ai' | 'saas';
  signIn: 'cli' | 'snapshot' | 'local-login' | 'env-key';
  credentials: Array<{ slot: Slot; label: string; suggestedEnv: string;
                       envWords: string; required: boolean; alsoAllows?: string }>;
  scopeField?: { label: string; pattern: string; required: boolean;
                 whenEmpty?: string };                  // 'personal' at boat.dev, otherwise absent
  offers: Record<'quota' | 'credit' | 'spend' | 'budget' | 'entitlement',
                 'yes' | 'part' | 'no'>;
}

interface DeclaredCall {            // in the adapter's own folder
  id: string;                       // 'credits'
  method: 'GET' | 'POST';
  url: string;                      // whole HTTPS address without a query part; may hold `{scope}`
  query?: Record<string, string>;   // fixed names and values; a value may be `{scope}`
  openQuery?: string[];             // names whose value the adapter gives for each call, such as a date
  body?: string;                    // POST only: fixed text; may hold `{scope}`
  keySlot: Slot;                    // the one key that goes to this address
  auth: { header: string; scheme: 'Bearer' | null };
  headers?: Record<string, string>; // fixed text, never a key
  maxBytes?: number;                // 512 KB when absent
  format?: 'json' | 'lines';        // 'json' when absent
  waitHeader?: { name: string; unit: 'seconds' | 'milliseconds' };  // a Unix time, see "Caching and waiting"
  errorCodeAt?: string[];           // where the error code stands in a refused answer, such as ['code']
}

type ErrorKind = 'missing_key' | 'key_rejected' | 'no_permission' | 'plan_required' | 'wrong_scope'
               | 'rate_limited' | 'provider_down' | 'timeout' | 'bad_answer' | 'newer_version';

type Answer =
  | { ok: true; json: unknown }     // `json` is null for 'lines'
  | { ok: false; kind: ErrorKind; status: number | null; retryAfterMs: number | null;
      code: string | null };        // from `errorCodeAt`, only when it is a short plain word; never shown

interface ReadContext {             // the eleven new readers
  hasKey(slot: Slot): boolean;      // never the key itself
  now(): number;
  request(callId: string, options?: {
    query?: Record<string, string>;                     // only names from `openQuery`
    onLine?: (row: unknown) => void;                    // needed for 'lines', called while the answer arrives; rows count only if the request ends ok
  }): Promise<Answer>;
}

interface ReadPart {                // what one declared call gave
  callId: string;
  measures: Measure[];
  windows?: UsageWindow[];
  missing?: MissingMeasure[];
  blocked?: boolean;                // only from the table "State Blocked"
  error?: { kind: ErrorKind; message: string; retryAfterMs: number | null };
}
interface ReadResult {
  parts: ReadPart[];
  plan?: string | null;
  identity?: string;                // stays inside the server
  spendDays?: SpendDay[];           // only days that the provider's own answer gives
}
interface SpendDay {                // fixed form, see "Balance and spend history"
  measureId: string;
  date: string;                     // YYYY-MM-DD, in `timeZone`; the last day when it covers several
  fromDate?: string;                // the first day, only when the amount covers several days
  amount: number;                   // zero or more
  currency: 'USD';
  timeZone: 'UTC' | 'America/Los_Angeles';
  basis: 'reported' | 'calculated'; // a reader only gives 'reported'
}

interface AdapterBase<P> {
  info: ProviderInfo;
  minIntervalMs: number;
  parseAccount(stored: unknown): P | null;              // checks a stored account
  sourceKey(account: P): string;                        // stops the same account twice
}
interface KeyAdapter<P> extends AdapterBase<P> {        // the eleven new ones
  kind: 'key';
  calls: readonly DeclaredCall[];
  cacheKey?(account: P): string;                        // rarely needed: the shared part is enough
  read(account: P, ctx: ReadContext): Promise<ReadResult>;
}
interface PresentAdapter<P> extends AdapterBase<P> {    // the twelve present ones
  kind: 'present';
  cacheKey(account: P, ctx: PresentContext): string | null;  // null: it calls ctx.throttled itself
  read(account: P, ctx: PresentContext): Promise<UsageAccount>;
}
interface PresentContext {          // only for the present readers
  localCredentials: boolean;                            // "Use local sign-ins"
  entries: StoredLoginEntries;                          // each login store is read once per status
  login(accountId: string): { identity: string; email?: string; workspace?: string } | null;
  claudeAuth(configDir: string): { value: Promise<ClaudeAuth | null>; at: number };
  bindClaudeIdentity(account: P, snapshot: UsageAccount, auth: ClaudeAuth | null, at: number): Promise<UsageAccount>;
  throttled<T>(key: string, minIntervalMs: number, read: () => Promise<T>): Promise<T>;
  now(): number;
}
```

- **Only declared calls.** Several keys can also write or spend. So `request` takes the ID of a declared call, never an address, a method, a header or a body. Before anything leaves the computer it refuses an ID that is not declared and a query name that is not in `openQuery`.
- **The adapter never holds the key.** `hasKey` only says whether the variable is set. `request` puts the key into the header that the call names: `Authorization: Bearer …` for most, `X-API-KEY` at Gamma, `x-manus-api-key` at Manus, `X-API-Key` at Instabox, the last three without a scheme.
- **Checking the key.** `request` removes spaces and line breaks at both ends. A key that then holds anything but printable ASCII without spaces is refused before the call, as `key_rejected` with our own words. The text of an exception is never passed on and never logged, because it can hold the key.
- **Checking the ID.** `request` always refuses an empty value, `.`, `..`, and anything with `/`, `\`, `?`, `#` or a control character, and only then checks the provider's pattern. The reason: `..` survives the encoding of an address and would change it. The ID is filled in only at `{scope}`, encoded for its place: for an address in `url` and `query`, for JSON text in `body`.
- **A call whose ID is not set is not made.** Its measure is missing with the reason `needs_scope`. At boat.dev `whenEmpty` fills in `personal`. A required ID that is not set gives the account the error `wrong_scope` without a call.
- A key goes only to the addresses that name its slot. The gateway key of Vercel never goes to `api.vercel.com`, and the team token never goes to the gateway.
- Without a key in a slot that is not required, its calls are not made, and their measures are missing with `needs_second_key`.
- No redirects, 15 seconds. An answer above `maxBytes` is `bad_answer`, and never a partial sum. With `lines` a line that cannot be read makes the whole answer `bad_answer`.
- An adapter may map a status or a code itself where a provider means something else by it, see "Errors". It never throws for a provider's answer.
- The shared part builds the account from the parts. `identity` is never sent, stored or logged.
- The twelve present readers keep their own requests, because the registry only wraps them.

Tests in SET-349:

1. Undeclared call, query name, address, method, header and body text are each refused, and the made-up network sees no call. A declared `GET` and a declared `POST` go through.
2. A test reads the source of the eleven new folders and of `providers/vercel-shared.ts`, and fails on `fetch(`, `fetchJson`, `node:http`, `node:https`, `node:child_process` and `process.env`.
3. A key with a line break inside, such as `test-api-token` + a line break + `x`: no call is made and no output or log holds any part of it. A key with a line break at its end works.
4. An ID that is empty, `.`, `..`, or holds one of the refused characters: refused for every provider, whatever its pattern says.

### The declared calls

| Provider | Call | Method and address | Query or body | Key slot and header | Other |
| -- | -- | -- | -- | -- | -- |
| OpenRouter | `credits` | `GET https://openrouter.ai/api/v1/credits` | – | `key`, Bearer | `waitHeader` `X-RateLimit-Reset`, milliseconds, on all four |
| | `activity` | `GET …/activity` | – | the same | `maxBytes` 4 MB: one row for each day, model and endpoint |
| | `budgets` | `GET …/workspaces/{scope}/budgets` | – | the same | |
| | `key` | `GET …/key` | – | the same | |
| Vercel AI Gateway | `credits` | `GET https://ai-gateway.vercel.sh/v1/credits` | – | `gateway`, Bearer | |
| | `budgets` | `GET https://api.vercel.com/ai-gateway/budgets/list` | `teamId={scope}`, `includeDefaultCovered=false` | `team`, Bearer | `waitHeader` `X-RateLimit-Reset`, seconds |
| Vercel hosting | `charges` | `GET https://api.vercel.com/v1/billing/charges` | `teamId={scope}`; open: `from`, `to` | `team`, Bearer | `lines`, 16 MB, `waitHeader` as above |
| xAI | `balance` | `GET https://management-api.x.ai/v1/billing/teams/{scope}/prepaid/balance` | – | `management`, Bearer | |
| | `invoice` | `GET …/{scope}/postpaid/invoice/preview` | – | the same | |
| | `limits` | `GET …/{scope}/postpaid/spending-limits` | – | the same | |
| Depot | `credit` | `POST https://api.depot.dev/depot.core.v1.CreditService/GetCreditBalance` | body `{}` | `org`, Bearer | on all three: `Connect-Protocol-Version: 1`, `Content-Type: application/json`, `errorCodeAt` `['code']` |
| | `spend` | `POST …/depot.core.v1.BillingService/GetSpendHistory` | body `{}` | the same | |
| | `contract` | `POST …/depot.core.v1.BillingService/GetContractUsage` | body `{}` | the same | |
| boat.dev | `limits` | `GET https://boat.dev/api/v1/limits` | `org={scope}` | `key`, Bearer | `errorCodeAt` `['code']` |
| | `spend` | `GET https://boat.dev/api/v1/spend` | `org={scope}` | the same | the same |
| Instabox | `usage` | `GET https://api.instabox.sh/v1/usage` | – | `key`, `X-API-Key` | |
| DigitalOcean | `balance` | `GET https://api.digitalocean.com/v2/customers/my/balance` | – | `token`, Bearer | `waitHeader` `ratelimit-reset`, seconds, on all three |
| | `wallets` | `GET …/v2/billing/my/wallets` | – | the same | |
| | `alerts` | `GET …/v2/billing/my/spend_alerts` | – | the same | |
| Railway | `plan`, `customer`, `agent` | `POST https://backboard.railway.com/graphql/v2` | three fixed query texts without a mutation, `{scope}` as their variable | `workspace`, Bearer | `Content-Type: application/json` |
| Gamma | `me` | `GET https://public-api.gamma.app/v1.0/me` | – | `key`, `X-API-KEY` | |
| Manus | `credits` | `GET https://api.manus.ai/v2/usage.availableCredits` | – | `key`, `x-manus-api-key` | |

- **Railway has three calls**, because one refused field in GraphQL empties everything above it. With one query a token that may not read `customer` would lose the plan name too.
- **Depot:** `RedeemCredit` in `BillingService` changes things. It is not declared. The owner's user token is not supported, because it needs the header `X-Depot-Org`.

### Measures

```ts
type Unit = 'USD' | 'credits' | 'hours';
type Basis = 'provider-reported' | 'calculated';
interface Base { id: string; label: string; basis: Basis; asOf?: string | null;
                 partOf?: string                   // the ID of the whole, in the same account
                 note?: string }                   // our own words beside the amount, such as 'estimate', at most 160
type Measure =
  | Base & { type: 'credit'; unit: 'USD' | 'credits'; amount: number;
             expiresAt: string | null; expiryCovers?: 'all' | 'earliest' }
  | Base & { type: 'spend'; unit: 'USD'; amount: number;
             periodStart: string | null; periodEnd: string | null }
  | Base & { type: 'budget'; unit: 'USD'; limit: number | null; used: number | null;
             remaining: number | null;             // only as the provider gives it
             period: 'day' | 'week' | 'month' | 'billing' | 'none' | 'unknown';
             resetsAt: string | null; covers: string;
             atLimit: 'stops' | 'message' | 'unknown' }
  | Base & { type: 'entitlement'; unit: Unit; included: number | null;
             remaining: number | null; renewsAt: string | null;
             endsOn?: string | null };             // a day, YYYY-MM-DD, that counts as a whole

type MissingReason = 'not_offered' | 'none_set' | 'plan_required' | 'needs_second_key' | 'needs_scope'
                   | 'no_figure' | 'no_permission' | 'failed' | 'other_currency' | 'unknown';
interface MissingMeasure { measure: 'quota' | Measure['type']; reason: MissingReason;
                           optional?: boolean;     // `no_permission` for a permission the setup calls optional
                           note?: string }         // our own words, such as 'no completed day yet'
```

New fields of an account, all optional in the type: `measures` (at most 30), `measuresLeftOut: number`, `missing: MissingMeasure[]` (at most 30), `staleAfterMs: number`, `nextReadAt: string | null`, `sameAs: string` (the ID of the first of two accounts that are the same one), `hidden: true`, `pinned: true`, and `errors[].kind`. A status from an older server has none of them; `nextReadAt` then counts as `null`, and `staleAfterMs` as five minutes.

- Quota stays in `windows`, because history hangs on the window IDs and labels.
- **An amount that is not known is a missing measure**, never a measure with an empty amount. `credit.amount` is always a number.
- **Parts.** A measure with `partOf` is a part or another view of the measure it names. Sums, "Credits running out first" and the list of owed balances skip it. It may be shown beside its whole. The status check refuses a `partOf` that names no measure of the same account or names itself. These are the parts:

  | Provider | Whole | Part |
  | -- | -- | -- |
  | Depot | `upcoming.total` | `upcoming.amountDue`: the same bill after credit |
  | xAI | `coreInvoice.totalWithCorr` | `coreInvoice.prepaidCreditsUsed.val` |
  | Manus | `total_credits` | `free_credits`, `periodic_credits`, `addon_credits`, `event_credits`, `refresh_credits` |
  | OpenRouter | the balance | what is left of the grant |

- **More than 30 measures.** The adapter puts them in a fixed order, keeps the first 30 and says in `measuresLeftOut` how many are left out. It looks at all of them for "Blocked" before it cuts. At Vercel AI Gateway archived and inactive budgets are skipped, and the team budget comes first.
- **Labels from providers** (names of budgets, users, projects): `cleanLabel` in `measures.ts` removes control characters and cuts to 80 characters. Every such label goes through it, and the status check refuses one that did not.
- **What is left of a budget:** `remaining` is filled only when the provider gives it: `cost.remainingUSD` at Instabox when it is above zero, and `remaining_usd` in `budgets[]` with an ordinary OpenRouter key. For Instabox `limit` and `used` are `null`. Nobody works out a limit from `remaining`, and nobody works out `remaining` from limit and used.
- Only `credit.amount`, `entitlement.remaining` and `budget.remaining` may be below zero. OpenRouter says that `remaining_usd` can be negative.
- **Currency:** amounts are typed as USD. Where an answer names a currency, the reader checks it. Another currency gives the measure as missing with the reason `other_currency`, never as a number in dollars. When some lines of one sum are in another currency, the whole sum is missing. Two answers name one: the Vercel charges (`BillingCurrency`) and Depot's credit balance (`currency`). At OpenRouter, Instabox, boat.dev, xAI and Depot's other calls the documentation or the field name says dollars or cents. DigitalOcean and Railway name none in the answer; the unit at Railway is an open point, so its amounts are missing until then.
- `measuresOf(account)` is the only way screens and texts read measures. It also turns the present `spend` and `balances` into measures: a spend with a limit gives a `spend` and a `budget` (`period: 'unknown'`, `atLimit: 'unknown'`), and a balance noted "Unlimited" gives no measure. No reader fills both.
- **Older than expected:** `usageFreshness` and the texts beside it use `staleAfterMs` of the account in place of the fixed five minutes: `usageFreshness` and `usageText` in `packages/usage/src/index.ts` and `present.ts` (SET-348), and the time of the last read on every screen (SET-359).
- The status stays version 1 with the same view ID. That alone does not protect older readers, see "Older readers".

### How each provider fills the measures, where it is not plain

- **OpenRouter:** read `/key` even when `/credits` succeeds, since an owner’s ordinary key can read both. A management key can have permission for workspace activity or budgets without account billing permission. When the key type is absent, enforcement data from `/key` identifies ordinary-key limits. Credit and current-key reads can fail independently and retain prior figures with their own observation times. Budgets with an ordinary key come from `budgets[]` only. `limit` and `limit_remaining` describe the same limit a second time (`key_limit` in that list) and are not used. On the first day of a month there is no completed day: spend is missing with `no_figure` and the note "no completed day yet", not 0.
- **Vercel AI Gateway:** `token_pass.window` is a quota window. `token_pass.remaining` and `token_pass.resets_at` are an `entitlement` in dollars (`remaining`, `renewsAt`). With the larger pass `window` is `null`, and the entitlement is still there. An idle window has zero usage and no reset time. Budgets use `quotaEntityId` for identity, with `scopeType` and `scopeId` as a fallback.
- **Vercel hosting:** ask for the last 62 completed Los Angeles days. Express both local midnights as ISO 8601 UTC timestamps, with inclusive `from` and exclusive `to`. Use only the latest billing period whose start is inside that range, and always give the period, because at the start of a period the latest lines can still belong to the one before. No lines: missing with `no_figure`, not 0. Above 16 MB: `bad_answer` with "too many charges to add up". Credit days reduce the period total and are omitted from the daily spend series. A net credit has no spend figure. The label says "Billed", because `BilledCost` leaves out use that a commitment covers.
- **xAI:** the balance has its sign turned round. The spend covers the calendar month of `billingCycle` in UTC, with a label that says the month. One budget: `limit` = `spendingLimits.effectiveSl.val`, `period: 'month'`, `atLimit: 'stops'`, `used: null`, `remaining: null`. The page says that the API stops once the prepaid credit is used up and the postpaid amount has reached the soft limit. At Railway "soft" means something else.
- **Depot:** the credit is `remaining_credit_minor` from `GetCreditBalance`, with `currency` checked and `observed_at` as `asOf`. It is always there, also as zero, and zero can hide a debt, so this call never shows a balance as owed. Spend is `upcoming.total`, an estimate. The contract is one `entitlement`: `included` = `usageBucketValue`, `remaining` = `remainingCredit`, `endsOn` = the day in `contract.end_date`. It is never a `credit` and never added to the balance, because no page says whether the two overlap. The end is shown as the end of the contract, not as an expiry. In `GetSpendHistory` and `GetContractUsage` an amount that is absent is 0 when the message around it is there, because this form of answer leaves out zeros (worked out from the definition, still to be confirmed by the live check). When the whole message (`upcoming`, `contract`) is absent, the measure is missing: `no_figure` for `upcoming`, `plan_required` for `contract`. When Depot refuses one of these two calls to a token, the reason is `no_permission`, which is optional here.
- **boat.dev:** `org` is always sent, because without it the answer is for the wallet that is active at that moment. `wallet: null` means an unlimited account: credit is missing with `no_figure`. `sandboxPlanDollars` is the monthly price of the plan and is not used. The included hours are the `entitlement`.
- **Instabox:** the budget is there only when `cost.remainingUSD` is above zero. Zero without `cost.spendLimit` gives no budget: missing with `no_figure`. The definition requires the field, so an answer without it is `unknown`.
- **DigitalOcean:** the spend has no period (`periodStart` and `periodEnd` are `null`), because the answer gives only "month to date" and the time of the reading. So it is not part of the top summary.
- **Railway:** until the unit is settled, credit, spend and limits are missing with `unknown`. `workspace.plan` comes from the call `plan`. `isTrialing`, `trialDaysRemaining` and `usageLimit` with `isOverLimit` stand on `workspace.customer`, so they need the call `customer`. `agentUsage` is a query of its own.
- **Gamma:** without `creditsRemaining` the credit is missing with `unknown`.

### An account that needs several calls

One rule for all, built once in the shared part, with one test for each point:

1. Measures from calls that worked are shown fresh.
2. A part whose call failed keeps its last good measures with their own `asOf`, and the error is shown. Without old values its measures are missing with `failed`. An answer that leaves the account `ok` by the table of reasons, such as a refused optional permission or a missing plan, is no failure here: it shows no error and starts no waiting time.
3. The account is then `partial`.
4. After a 429 on any call the whole account waits, and `nextReadAt` is set. After another failure of a call the account waits as in "Caching and waiting". When several calls failed, the longest wait counts.
5. A refused key on any call with the first key makes the account `unauthorized`. A refused second key touches only its own measures: they are missing with `failed`, the account is `partial`, and the calls with that key are left out for ten minutes while the others go on as usual.

So a 429 on `/activity` never throws away a fresh `/credits`. The present throttle would: it returns the old entry for any error code that ends in `rate_limited`.

### State of an account

The first line that fits counts.

| State | When |
| -- | -- |
| `unauthorized` | a required key is not set, or the first key is refused, also when old values are shown |
| `blocked` | a fact from the table below |
| `unavailable`, `unsupported`, `unauthorized` | nothing was read and there are no old values: the state of the error kind |
| `partial` | a missing measure that makes it so (next table), or a part that shows old values after a failure |
| `ok` | otherwise |

| Reason of a missing measure | State of the account |
| -- | -- |
| `not_offered`, `none_set`, `plan_required`, `needs_second_key`, `needs_scope` | stays `ok` |
| `no_figure`, only in the cases listed below | stays `ok` |
| `no_permission` for a permission the setup calls optional | stays `ok` |
| `no_permission` otherwise, `failed`, `other_currency`, `unknown` | `partial` |

`no_figure` is allowed only when the answer was read completely and the provider itself means "there is no figure here". These are all the cases:

| Provider | Case | Sentence on screen (`note`) |
| -- | -- | -- |
| OpenRouter | spend, on the first UTC day of a month | "no completed day yet" |
| Vercel hosting | the charges answer is complete and has no lines | "no charges yet" |
| Depot | the spend answer is complete and has no `upcoming` | "no open bill yet" |
| boat.dev | `wallet` is there and is `null` | "unlimited account, no wallet" |
| Instabox | `cost.remainingUSD` is there and is 0, without `cost.spendLimit` | "no limit set" |

A field that is absent or renamed, a value of the wrong type, or an answer nobody has seen before is `unknown`, and the account is `partial`. A screen shows the sentence, never 0 and never an empty bar.

Optional are: Activity and Budgets at OpenRouter; spend and contract at Depot; `/spend` at boat.dev for a member of an organization.

### Balance and spend history

`packages/usage/src/measure-history.ts` (SET-348) holds the types, the check and the arithmetic. SET-350 writes the file and answers the local request for it in `server.mjs`. SET-359 draws it. The quota history stays as it is.

```ts
// usage-measures.json, beside usage-history.json
interface MeasureHistory { schemaVersion: 1; series: Record<string, Record<string, MeasureSeries>> }  // account ID, measure ID
type MeasureSeries = CreditSeries | SpendSeries;
interface CreditSeries { type: 'credit'; unit: 'USD' | 'credits';
                         days: Array<{ date: string; at: string; amount: number }> }   // the last reading of each day
interface Reading { at: string; date: string; amount: number; periodStart: string | null }
interface SpendSeries { type: 'spend'; unit: 'USD'; timeZone: 'UTC' | 'America/Los_Angeles';
                        base: Reading | null;      // the last reading of an earlier day; calculated days count from it
                        last: Reading | null;      // the newest reading
                        days: Array<{ date: string; fromDate?: string; amount: number | null;   // null: not known
                                      basis: 'reported' | 'calculated' }> }
emptyMeasureHistory(): MeasureHistory
isMeasureHistory(value: unknown): value is MeasureHistory
recordMeasureHistory(history, status, { spendDays?: Record<accountId, SpendDay[]>, now?: number }): MeasureHistory
removeMeasureAccount(history, accountId): MeasureHistory
```

- A calculated day is `last` minus `base`. While the day goes on, each reading replaces its entry. Once a reading falls on a later day, the previous `last` becomes the `base`. Without a `base` there is no entry yet.
- A measure whose days the provider reports keeps only those: nothing is calculated for it.
- Kept: the last reading of each day for every `credit` measure (local day) and every `spend` measure (day in the time zone of its period, UTC where the provider names none), with unit, time and, for spend, its period; and the `SpendDay` entries. As many days as the quota history keeps.
- **Reported days** come from the provider's own answer, in `spendDays`: OpenRouter `/activity` (UTC) and Vercel hosting `charges` (Los Angeles).
- **Calculated days** are the difference between two readings of the same spend. This holds for all other providers with a spend, boat.dev included: its `/spend` has no date and always answers for the whole current period. They are marked as calculated.
- **The same day read again:** an entry with the same `measureId` and `date` replaces the older one. It is never added to it.
- **A new period began between two readings:** counting starts at zero of the new period, so the amount is the new reading, from the start of the new period. What was spent in the old period after its last reading is `unknown`. DigitalOcean gives no period; there a new calendar month in UTC counts as a new one.
- **No reading for one or more days:** the difference is one entry for the whole gap, with `fromDate`, the day after the `base`. It is not put on one day and not spread over the days.
- **The provider corrects a figure downwards:** no negative day. The day is `unknown`, and the corrected figure becomes both `base` and `last`, so the next day counts from it.
- The first reading ever gives no day yet. A day without an entry is `unknown`, never zero.
- Spend is never worked out from a credit balance, because a top-up would hide it. A measure with `partOf` is not kept.

### Next try

`nextReadAt` is the time before which this server does not ask the provider again.

- Set when the last try failed and the server is waiting because of it: after a 429, after a refused key, and after any other failure with a waiting time (see "Caching and waiting"). It is the time of the failed try plus that waiting time, so it can be up to 24 hours away.
- `null` when the last read worked, when no key is set, and when no waiting time runs. A refused second key does not set it, because the other calls go on as usual. The normal time between two reads does not set it.
- The server sets it from its waiting rule, not the adapter. It stands beside the last good values, whose own time stays in `observedAt`.
- With last good values the server also adds the error of the failed try. Today the waiting rule gives the old values back without a word, so a screen could not tell "asks to wait" from "current". This holds for all providers. A present provider keeps its own error code; `kind` stands beside it.
- It is the earliest time, not a promise: the server reads only when a page or a tool asks. The design shows it as "next try not before", with the day when it is not today, so that a long wait is not taken for a fault.

### State "Blocked"

A reader sets `blocked` only from the fact in this table.

| Provider | Fact that sets `blocked` |
| -- | -- |
| OpenRouter | with an ordinary key: an entry of `budgets[]` in `/key` has `remaining_usd` of zero or less. The page says that requests are then refused. With a management key nothing does |
| Vercel AI Gateway | an active budget for the whole team (`scopeType` is `team`) has `currentSpend` at or above `limitAmount`. The page says that every request of the team is then refused. Needs the second key. A budget for one project, key, user or app does not set it |
| Vercel hosting | nothing |
| xAI | nothing. The page gives the limits, but no field says that use is stopped |
| Depot | nothing |
| boat.dev | `canStart` in `/limits` is `false`: the account cannot create or run sandboxes now |
| Instabox | `cost.spendLimit` is present, and only then. The definition says that it is set while the organization's budget refuses its paid sandboxes. `cost.remainingUSD` of zero does not set it, because it is also zero when there is no limit |
| DigitalOcean | nothing. Its alerts only send a message |
| Railway | `usageLimit.isOverLimit` is `true` while a `hardLimit` is set. The limit of the agent does not set it, because the services go on. Needs the call `customer` |
| Gamma | nothing |
| Manus | nothing |

- **Nothing else sets it.** A balance of zero or below, a used-up limit that is not in this table, and an answer 402, 403 or 429 do not. The error table below never gives `blocked` either.
- The measures that were read stay visible. `blocked` goes before `partial`.
- Reason texts of a provider (`blockedReason` at boat.dev, `spendLimit.message` at Instabox) are not shown.
- The present providers do not change. Among them only ChatGPT sets it, when it reports that ordinary use is not allowed. `status: "rate-limited"` at OpenCode Go does not set it; the window then shows 100 %.
- Known limit: a budget at Vercel AI Gateway can also count use with your own provider keys. A team can then be stopped although `currentSpend` alone looks lower, so "Blocked" may come late there.

### Older readers

A reader can be older than the server that writes the status. Today's `isUsageStatus` refuses the whole status for one unknown provider, for more than 20 accounts and for a balance below zero. What is already installed or open cannot be changed any more. So this is what happens once the new server runs and one of the three is true:

| Older reader | Where it checks | What it shows then |
| -- | -- | -- |
| Dashboard page that stayed open over the update | `apps/usage/src/App.svelte`, `readStatus` | the red line "Status response is invalid." with Retry. The old values stay. Retry and the automatic refresh fail again until the page is loaded anew; then it is the new page |
| The same page inside another program (`embedded`), which gets its status by message | `App.svelte`, `receive` | "The host sent invalid usage status. The last valid observation is retained." The old values stay. No such program is in this repository |
| MCP App view that is still open in a chat, or that the host kept | `apps/usage/src/mcp-bridge.ts`, `statusOf` | after Refresh: "Could not refresh: The usage_status result is not a usage status this view can show." above the old values. As the first result: the same sentence in place of the dashboard. The text answer to the agent is complete |
| Menu-bar app (SET-14 to SET-16) | not built yet | nothing today. If it is ever built with today's check, it refuses everything too. It has to use the new check |

Readers without a check:

- Agents and scripts that read `subset usage status --json` or the result of `usage_status` get everything, also providers and fields they do not know.
- An MCP host that keeps an old tool list does not know the new names for the `provider` argument until it connects again. Without that argument it gets all accounts.
- `usage-history.json` is no problem: its check already allows 50 accounts and knows no provider names.

**What SET-348 builds**, so that this does not happen again with the next provider: `readUsageStatus(value)`. It gives `{ status, leftOut }`, or `null` only when the frame itself cannot be read (version, view ID, time, list of accounts). The three places above use it.

| Found in the status | What the reader does |
| -- | -- |
| provider, state, measure type or unit it does not know | keeps the account with ID and name but no values: provider `unknown`, state `unsupported`, error kind `newer_version`. The screen shows "Needs a newer Subset" |
| known provider, but a value that is wrong | keeps the account with ID and name but no values: state `unavailable`, error kind `bad_answer` |
| an account without a usable ID, or with one that is there twice | leaves it out and counts it in `leftOut` |
| more than 50 accounts | keeps the first 50 and counts the rest in `leftOut` |

- All other accounts stay as they are.
- `unknown` is a provider value for display only. It is not in the catalog, the setup or the MCP argument. The server uses it too, for a stored account it does not know.
- `isUsageStatus` stays the strict check for what this version writes itself.

### Account identity

- An account is its own random ID. Its name, variables and scope can change; history hangs on the ID.
- The same provider, variables and scope cannot be added twice.
- When two accounts have the same `identity`, the later one gets `sameAs`. Both stay visible. Totals count it once. Nothing is joined.

### Errors

| `kind` | When | Account state, when nothing else was read |
| -- | -- | -- |
| `missing_key` | variable not set | `unauthorized` |
| `key_rejected` | 401, or a key that cannot be sent | `unauthorized`, also when old values are shown |
| `no_permission` | 403, or a denied field | `unauthorized` |
| `plan_required` | the plan does not have it | `unsupported` |
| `wrong_scope` | the team, organization or workspace ID was not found, does not fit, or a required one is not set: 400 or 404 while an ID is set, and what an adapter maps to it | `unavailable` |
| `rate_limited` | 429 | last good values stay; `unavailable` when there are none. `nextReadAt` says when the next try is |
| `provider_down` | 5xx or network | `unavailable`, or last good values |
| `timeout` | no answer in time | `unavailable`, or last good values |
| `bad_answer` | wrong shape, too large, and every other status, such as 400, 402, 404 and 409 without an ID | `unavailable`, or last good values |
| `newer_version` | stored provider not known, or a newer server sent something this reader does not know | `unsupported` |

When other measures were read, the state follows "State of an account".

An adapter maps these itself:

| Provider | Answer | Kind |
| -- | -- | -- |
| `api.vercel.com`, both Vercel providers | 403 | `key_rejected`, "Vercel refused this token: it is wrong, expired or not allowed to read this". Vercel gives 403 for a wrong token too |
| | 401 | `wrong_scope`, "the team ID is missing or was not accepted" |
| `ai-gateway.vercel.sh` | – | the general table |
| Depot | the code in the answer: `unauthenticated`, `permission_denied`, `failed_precondition`, `resource_exhausted`, `unavailable` | `key_rejected`, `no_permission`, `plan_required`, `rate_limited`, `provider_down`; any other code `bad_answer` |
| Railway | status 200 with `errors` | a refusal of the token `key_rejected`, of a field `no_permission`, an unknown workspace `wrong_scope`, everything else `bad_answer` |
| boat.dev | 403 with `owner_only` on `/spend` | `no_permission`, optional |

The codes of Depot are the usual ones of its protocol; which of them it uses for an organization without a contract is an open point for the live check. Messages are our own words and never a provider's text. The six account states of today stay.

### Caching and waiting

- One cache and one waiting rule for all providers, the twelve present ones included: the throttle in `packages/usage-cli/src/reads.mjs`. SET-349 extends it.
- **Its key** has a shared part and the adapter's own part. The shared part is the provider, the account ID and, for the eleven new ones, a fingerprint of the variable names, the key values and the scope, made with a random value per start. The own part is `cacheKey(account, ctx)`. The present providers keep what is in their key today:

  | Provider | Own part of the key | Normal time |
  | -- | -- | -- |
  | Pi, OpenCode, omp, Hermes | identity of the stored login, or `none` | 2 minutes |
  | Claude Code | the email that is signed in; only the live read is reused, not the snapshot, so its adapter calls `ctx.throttled` itself | 5 minutes |
  | Factory Droid, Devin | whether local sign-ins are on | 1 minute |
  | Cursor (team) | name of the variable and user ID | 1 minute |
  | Cursor (app) | nothing more | 2 minutes |
  | Amp | nothing more | 1 minute |
  | ChatGPT/Codex | its own `codexKey(profile)`, which is dropped with `throttled.forget` after a reset | 30 seconds |
  | Antigravity | not reused; it reads a snapshot file | – |

  One test each: a replaced login, local sign-ins turned off, and another Claude email never show the earlier values.
- **A changed key.** The variables of a running program do not change from outside. So a new key is seen after a restart, or when the account names another variable. Both give a new read at once. The setup and the message for a refused key say "and restart Subset".
- After a 429: wait as long as the provider says, at most 24 hours. Five minutes when the time cannot be read or there is none. `retryAfterOf` in `local-auth.ts` stops at one hour today; SET-349 changes that.
- **Where the time is:** `Retry-After` first, as seconds or as a date. Otherwise the header that the declared call names in `waitHeader`, a Unix time with its unit: `X-RateLimit-Reset` in seconds at Vercel and in milliseconds at OpenRouter, `ratelimit-reset` in seconds at DigitalOcean. One test for each of the four forms.
- **Any failed answer with a readable `Retry-After`** waits that long, within the 24 hours, not only a 429. The Vercel charges send it with a 503.
- After a refused key: wait ten minutes.
- **Exception:** where Subset cannot see that the sign-in changed (Codex, Amp without a key variable, Claude Code), it waits one minute after a refused sign-in. Codex and Amp keep their sign-in to themselves, and for Claude Code Subset would have to ask the keychain. The old values carry the state "Key refused" and their own time here too.
- After any other failure (provider down, no answer in time, answer that cannot be read): one minute, or the normal time between two reads when that is shorter, as today.
- After each of these failures the last good values stay, with their own time and the error of the failed try. After a refused key they are never shown as current: the account has the state `unauthorized` ("Key refused").
- **Turned off, signed out or not set is no failure.** Local sign-ins that were turned off, Claude Code without a sign-in, and a variable that is not set: the values go away at once and are not kept. One test each.
- Refresh never goes round these times. The waiting time lives in the running server. A new start, and each single `subset usage status`, begins without it, as today.
- For the twelve present providers IDs, labels, window IDs, error codes and stored fields stay. What changes for them is the waiting rule, which is the shared one.
- One test for each case: 429 with a readable time, 429 without one, refused key, provider down, no answer in time, answer that cannot be read, account that names another variable, refused sign-in that Subset cannot see (one minute).

- At most four reads run at once.

| Provider | Read again after |
| -- | -- |
| OpenCode Go | 2 minutes (as today) |
| OpenRouter, Vercel AI Gateway, boat.dev, Manus | 5 minutes |
| Instabox | 10 minutes |
| xAI, DigitalOcean, Railway, Gamma | 15 minutes |
| Depot | 30 minutes |
| Vercel hosting | 6 hours |

An account counts as older than expected after twice its time, and never before five minutes.

### Settings and history

- `codex-profiles.json` and `usage-preferences.json` keep their format and are not moved.
- New providers go into `usage-accounts.json` in the same folder: `{ "schemaVersion": 1, "accounts": [...] }`. It holds names of variables, never a key.
- Account IDs are unique over both files.
- **Two limits:** at most 50 accounts in all, and at most 20 of them in `codex-profiles.json`. An older version refuses that whole file above 20 and would then show nothing. Each limit has its own test and its own message.
- An entry that is not known or broken is kept and shown. It never stops the others.
- `usage-history.json` stays version 1 and keeps quota percentages only. IDs and labels of present windows do not change. The balance and spend history is `usage-measures.json`, a file of its own beside it.
- Going back to the older version works: it does not read the two new files, and the old settings file stays within what it accepts.
- Known limit: two settings files in one folder (`SUBSET_USAGE_PROFILES_FILE`) share one `usage-accounts.json`, as they share the preferences today.

### Marks a person sets: hidden and pinned

- Each stored account can hold `"hidden": true` and `"pinned": true`, in `codex-profiles.json` as in `usage-accounts.json`. A mark that is not set is not written. An older version ignores both, and drops them when it next saves its own file.
- The status carries them as `hidden: true` and `pinned: true` on the account. The strict check allows only `true`.
- **A hidden account is still read**, on the same times as before, and both histories go on. Nothing in the reading, waiting or joining of accounts looks at the marks.
- Only what is shown changes: no page, chip, count, list or total has a hidden account, except the Accounts page. Totals say how many are left out. Count the hidden accounts from the accounts in the status, never from a stored list.
- When one login used in several tools is shown as one account, the mark is that account's. When two accounts are the same one (`sameAs`) and the first is hidden, the second counts in its place.
- A pin stays while the account is hidden. Removing an account removes its marks with it.
- Agents: `subset usage status` and the structured result of `usage_status` hold every account with its marks, and the text answer leaves hidden accounts out and says how many. The view inside an agent leaves them out and says how many; it never changes a mark.
- Pins that a browser kept (`subset.usage.pinned`) are sent to the service once, for accounts that still exist. The browser then notes `subset.usage.pinsMoved` and keeps the old entry, so an older version still finds it.

### Look settings

All of them are kept per browser in `localStorage`, read and written inside `try`/`catch`. Without storage, or with a value that is not known, the default counts and the page works.

| Setting | Values, default first | Dashboard | View inside an agent |
| -- | -- | -- | -- |
| Mode | `system`, `light`, `dark` | `subset.usage.appearance`, field `mode`; at first from `subset.usage.theme` | follows the chat, or the system when the chat gives none; never stored |
| Colour scheme | a family of `@subset.dev/ui`, its default first | `subset.usage.appearance`, field `family` | the default |
| Density | `comfortable`, `compact` | `subset.usage.look`, field `density` | `comfortable` |
| Used or left | `used`, `left` | `subset.usage.look`, field `percent`; at first from `subset.usage.percentMode`, where `remaining` means `left` | `subset.usage.mcp.look`, field `percent` |
| Card settings for all kinds: bars, used or left, trend charts | as in the design | `subset.usage.look`, fields `bars`, `percent`, `trends` | `subset.usage.mcp.look`, the same fields |
| **Card settings for one kind of account** | only what differs from all kinds | `subset.usage.look`, field `kinds`: `{ [category]: { bars?, percent?, trends? } }` | `subset.usage.mcp.look`, the same field |
| **What each provider shows** | everything | `subset.usage.look`, field `off`: `{ [providerId]: string[] }`, the parts its cards leave out: `quota:<label>`, `trend`, `credit`, `spend`, `cap`, `plan` | `subset.usage.mcp.look`, the same field |
| Credits on coding passes, sorting | on; `default`, `recent`, `expiring` | `subset.usage.look`, fields `money`, `order`; at first from `subset.usage.showCredits`, `subset.usage.sort` | `subset.usage.mcp.look`; at first from `subset.usage.mcp.sort` and `subset.usage.mcp.trends` |
| Refresh by itself | `5`, `0`, `15`, `30` minutes | `subset.usage.autoRefresh`, as today | none |

- Old entries are read only while the new one does not exist, and stay where they are.
- A limit that a provider's cards leave out still counts in "Running out", in "Close to the limit" and in the account's window.
- Typeface and layout style are fixed and have no setting.
- `localCredentials` stays in `usage-preferences.json`, because the service acts on it.

### Local requests

Beside the present ones, under the same session and header rules. No answer ever holds the value of a variable.

| Request | What it does |
| -- | -- |
| `GET /api/status` | as today, with the new fields |
| `GET /api/profiles` | as today. An account that is read with a key also has `credentials: { [slot]: variable name }`, and `scope` when it has one |
| `POST /api/profiles` | as today; for every provider with setup fields also `{ provider, label?, credentials: { [slot]: variable name }, scope? }`. For a present provider the slot `key` is its `credentialEnv`, and `scope` is the user ID of a Cursor team account |
| `POST /api/profiles/check` | the same body as adding. Reads once and saves nothing: `{ state, errors, gives }`, where `gives` names the measures that came. A second check of the same variables and ID within a minute gets the same answer |
| `PATCH /api/profiles/{id}` | any of `label`, `hidden`, `pinned`; the marks take `true` or `false`. Anything else is refused |
| `DELETE /api/profiles/{id}` | as today, for both settings files; also removes both histories of the account |
| `GET /api/variables` | `{ [providerId]: { [slot]: string[] } }`: the names of the variables that are set where Subset runs and that the slot may use, at most 20 each |
| `GET /api/measure-history` | the balance and spend history |
| `DELETE /api/history` | clears both histories |

`usage_history` of the MCP server gets one more field, `measures`, with the same series cut to the days in the asked range. It is left out when there are none.

### Words for agents

The MCP texts in `packages/usage-cli/src/mcp.mjs` change in SET-350: an observation is stale after the account's own `staleAfterMs`, not after five minutes; data comes from local sign-ins only when they are turned on, and from accounts with a key always; the provider names in the description of the tool come from both settings files.
