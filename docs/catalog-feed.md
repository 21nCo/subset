# Catalog feed publishing

The `subset.catalog@1` feed (contract and reader rules: [packages/catalog/README.md](../packages/catalog/README.md#catalog-feed-subsetcatalog1)) is served at:

```text
https://catalog.subset.dev/catalog/v1.json
content-type: application/json
cache-control: max-age=300
```

`subset` and the Subset manager app for Mac read it. `https://subset.21n.dev/catalog/v1.json` serves the same document for versions of them that read it there; `SUBSET_CATALOG_URL` can name either address, and no other host is accepted. The **Catalog feed** workflow ([`.github/workflows/catalog-feed.yml`](../.github/workflows/catalog-feed.yml)) builds it with `scripts/catalog-feed.mjs` and deploys it as the one static asset of the `subset-catalog-feed` Worker ([`apps/catalog-feed`](../apps/catalog-feed)) on two Cloudflare accounts:

| Address | Account | Configuration | GitHub environment |
| --- | --- | --- | --- |
| `catalog.subset.dev` | 21n (`1befb9044360e6ea040ea5038f8ddb5a`) | `wrangler.production.jsonc` | `catalog-feed-production` |
| `subset.21n.dev` | 21n-dev (`c801efc2879825babdb9b2534199c4dd`) | `wrangler.jsonc` | `catalog-feed` |

A reader that fetches it at most every five minutes sees a change within about five minutes of the deploy.

## When it runs

| Trigger | What it does |
| --- | --- |
| Push to `dev` or `main` touching `packages/catalog/**`, `native/*/macos-release.json`, `release-packages.json`, the generator or its release helper `scripts/release-macos.mjs`, a package's `package.json` (`packages/*/package.json`: a release target's name and bin decide whether it is listed as a tool), `apps/catalog-feed/**`, the workflow, or the root `package.json` or `package-lock.json` (they decide the wrangler that builds and deploys the Worker) | Builds and deploys |
| `release` `published`, `edited` or `deleted` (beta channels come from GitHub pre-releases) | Builds and deploys |
| A successful **Release macOS app** run (`workflow_run`): its beta pre-releases are created with the workflow's token, which fires no `release` event | Builds and deploys |
| Daily at 05:17 UTC (tools' versions come from npm dist-tags, which change without a commit here) | Builds and deploys |
| `workflow_dispatch` from `dev` or `main` | Builds and deploys; from another branch it fails unless `dry_run` is set |
| `workflow_dispatch` with `dry_run` | Dry run of the branch it was started on |
| Pull request touching the paths above | Dry run of the pull request |

Every deploy builds `dev`'s head, whatever started the run: `main` and release tags trail `dev`, and building them would deploy an older catalog than the last `dev` deploy. Deploys run one at a time; GitHub replaces a pending deploy with a newer one, so the last deploy is the newest build. Only a run that can deploy joins that queue: a dry run, a run for a failed macOS release and a deploy request from a branch other than `dev` or `main` each run on their own, so none of them can replace a pending deploy. A dry run builds the commit it was started on, validates the feed, builds both Workers with `wrangler deploy --dry-run`, uploads the feed as the run's `catalog-feed` artifact, and deploys nothing. It needs no Cloudflare credentials:

```sh
gh workflow run catalog-feed.yml --ref <branch> -f dry_run=true
```

## Jobs and credentials

- **generate** has no environment and no secret, and only the run's read-only token (`contents: read`), which the generator sends to `api.github.com` so the releases list is not rate limited on a shared runner address. It runs `npm ci`, builds `@subset.dev/catalog`, runs the generator, checks the written file with `apps/catalog-feed/check-feed.mjs` (size, schema, uniqueness: the reader rules), checks it against the latest published launcher (below), runs `wrangler deploy --dry-run` for both configurations, and hands the feed on as an artifact with its SHA-256 and commit. A feed that fails any check fails this job, so nothing is deployed and the hosted feed stays as it was.
- **deploy** needs `generate`, is skipped for dry runs, and runs once per account, each in its own GitHub environment (the table above), which holds that account's `CLOUDFLARE_API_TOKEN`. Neither waits for the other or stops it by failing. Each checks out `dev` by name, never a ref taken from the event or from `generate`'s outputs, and stops without deploying unless the commit `generate` built is in `dev`'s history and `dev` has not changed any path that starts this workflow since: the feed's inputs, the Worker (`apps/catalog-feed/**`), the workflow, and the root `package.json` and `package-lock.json`, so the wrangler it installs is the one `generate`'s `wrangler deploy --dry-run` built with. A push to `dev` in between that changes none of them, such as another app's source, does not stop the deploy; one that changes them started its own run, which deploys after this one stops. It then checks the downloaded feed against `generate`'s SHA-256, installs only the `@subset.dev/catalog-feed` workspace's packages (wrangler, and `yaml` for its tests) from the lockfile with install scripts off (no repository build or install code runs next to the token), and runs `wrangler deploy`. The account ID is pinned in each configuration, so a token cannot deploy the feed anywhere else.

**Installed launchers.** The schema is closed, so a launcher refuses the whole feed when it holds a field its own copy of the schema does not know. `generate` therefore downloads the latest published `subset.dev` (`npm pack`, which checks the registry's integrity value), and `apps/catalog-feed/check-published.mjs` validates the feed against the `catalog.schema.json` in it, without running any of its code. A feed that launcher would refuse fails the run, a pull request's dry run included. Launchers before 0.2.0 read no feed, so while one of those is the latest there is nothing to check.

`apps/catalog-feed/test/catalog-feed.test.mjs` (in `npm run check`) holds this contract: no secret, environment or write permission in `generate`; every checkout either names `dev` or, in a dry run only, builds the run's own commit; the one step with the token is the deploy in `deploy`, after the commit check (run against a scratch repository whose `dev` moves), the checksum check and the scriptless install; the path filters cover every file the generator reads; the dry-run conditions; each Worker's account and route, and the headers; `check-feed.mjs` refusing every invalid feed fixture; and `check-published.mjs` refusing an added field.

## The Workers

`apps/catalog-feed/wrangler.jsonc` and `wrangler.production.jsonc` describe the same Worker, with static assets only, no script, bindings or storage; only their account and route differ. `public/_headers` sets `Content-Type: application/json` and `Cache-Control: max-age=300` on `/catalog/v1.json`; `public/catalog/v1.json` is written by the workflow and never committed. Every other path is a 404. Each Worker's custom domain is its only route: there is no `workers.dev` or preview URL. To serve it locally:

```sh
npm run build --workspace=@subset.dev/catalog
mkdir -p apps/catalog-feed/public/catalog
node scripts/catalog-feed.mjs --out apps/catalog-feed/public/catalog/v1.json
cd apps/catalog-feed && npx wrangler dev
```

Data and cost: the feed is public metadata (names, versions, download URLs and checksums of public releases), with no user data, served from Cloudflare's edge. A static-assets Worker has no per-request script cost on either account's plan. No Superfunctions package applies: there is no auth, storage, upload or API client to share.

## Setup (owner)

The first deploy to each account needs, in GitHub and Cloudflare (SET-236 item 1, SET-242):

1. For 21n-dev, a GitHub environment `catalog-feed` with the secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token limited to the 21n-dev account that can deploy Workers and attach a custom domain on the `21n.dev` zone (Workers Scripts: Edit on the account; Workers Routes: Edit, DNS: Edit and Zone: Read on the zone; SET-236 confirms the set).
2. For 21n, a GitHub environment `catalog-feed-production` with its own `CLOUDFLARE_API_TOKEN`: the same permissions, limited to the 21n account and the `subset.dev` zone. The deploy creates `catalog.subset.dev` as the Worker's custom domain, so no DNS record of that name may exist beforehand.
3. Deployment rules for both environments allowing the branches `dev` and `main` and the tags `macos/*/v*`: a `release` event runs from its release's tag (only macOS apps have GitHub releases); schedule and `workflow_run` runs are on `dev`.

Until an environment's token is set, its deploy job skips its steps and ends green with a notice; the other account's deploy and the dry runs are not affected. Do not release a version of `subset.dev` or Subset for Mac that reads `catalog.subset.dev` before that address serves the feed. Both addresses are proven live in SET-237 and SET-242.

## Rollback

Readers refuse a feed generated before the one they have cached, so putting an earlier file back does not reach people who already fetched the bad one: they keep it, with a warning, until a newer feed is deployed. To undo a bad entry, fix its source (catalog, release or dist-tag) and dispatch the workflow on `dev`, which builds a newer feed and deploys it to both addresses.

While that is not possible, an earlier feed helps only readers with no cached copy. `wrangler rollback` in `apps/catalog-feed` (with that account's token, and `--config wrangler.production.jsonc` for `catalog.subset.dev`) restores a Worker's previous version, and with it the previous feed; roll back both. Re-running only the `deploy` job of an earlier run redeploys that run's feed while `dev` has not changed the feed's inputs, the Worker, the workflow, the root `package.json` or `package-lock.json` since it was built and its artifact is kept (7 days); re-running the whole run builds `dev`'s head again. Before a rollback, disable the **Catalog feed** workflow and let any running deploy finish or cancel it, so no deploy publishes the bad feed again; re-enable it once the source is fixed, since the next scheduled run would otherwise restore the bad entry.
