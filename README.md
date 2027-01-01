<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://cdn.21n.org/subset/social/v1/github/banner-dark.png">
  <img src="https://cdn.21n.org/subset/social/v1/github/banner-light.png" alt="Subset: Name the job. Find the app." width="100%">
</picture>

<div align="center">
  <h1>Subset</h1>
  <p><strong>The useful subset of everything.</strong></p>
 <p>Growing directory of focused apps: Use it yourself. Build it in. Give it to your agent.</p>
</div>
<div align="center">
  
<br />

[![Status: Alpha](https://img.shields.io/badge/status-alpha-orange.svg)]()
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](/LICENSE)
[![Discord](https://img.shields.io/discord/831815510563749889?logo=discord&amp;logoColor=white)](https://discord.com/invite/9HJqKYTZKg)
[![YouTube](https://img.shields.io/youtube/channel/views/UCEE8Uvy4krxIGXAGy2q5wrA?style=flat&logo=youtube&logoColor=white&color=FF0000&label=@21nCo)](https://www.youtube.com/@21nCo)


</div>

---
Subset is a collection of small, independently useful apps. Each app solves one focused problem and can, where its platform allows, also serve as a capability inside 21n products or as an interface returned by an AI agent.

The first pilots are a **usage dashboard** and a **PDF annotation and review tool**. The local usage dashboard supports isolated Codex/ChatGPT connections, Claude Code and Antigravity CLI quota snapshots, Cursor team-member spending, and, with opt-in local sign-ins, live usage for Claude, personal Cursor, Factory Droid, Devin, Amp, and logins stored by Pi, OpenCode, omp, and Hermes. It runs as `subset usage`, the `@subset.dev/usage` CLI published on npm; its hosted web, embed and agent-view surfaces are not released, and neither is the PDF pilot. The directory labels availability accordingly.

## Product model

A Subset capability has a clear user outcome, its own data and operations, and one or more delivery surfaces:

| Surface | Example |
| --- | --- |
| Standalone web app | A usage dashboard opened from the Subset directory |
| Embedded web view | The same usage view inside Nucleum or Outright |
| Agent interface | A trusted, registered view shown beside a structured tool result |
| Agent CLI and skill | A shell-capable agent reads structured status or opens a local view through a published CLI |
| Native app or package | Clipboard history or system capture on macOS/iOS |

The directory at `subset.dev` should eventually show only the surfaces actually shipped for each capability. Web install, desktop download, native import, agent CLI/skill, and hosted agent view are separate release claims. A local browser view does not imply in-agent embedding.

## Repository

This is an npm workspaces monorepo:

```text
apps/
  directory/             Svelte and Tailwind directory scaffold
packages/
  catalog/               Typed catalog metadata shared with the directory
scripts/
  check-workspaces.mjs   Workspace and boundary validation
```

Future capability packages belong under `packages/<capability>/`; their standalone hosts belong under `apps/<app>/`. Native Swift packages and app targets may live under `native/` and are validated through Xcode rather than npm workspaces. The directory is a discovery and distribution surface, not the runtime owner of every capability.

Every workspace, published or private, uses the `@subset.dev/<name>` scope; we do not own `@subset` on npm. The exception is the launcher `subset.dev` (`packages/subset-dev`, command `subset`), which runs the published CLIs as `npx subset.dev <tool>`. A private domain package that would share a name with a published CLI takes the `-core` suffix (for example `@subset.dev/usage-core`). App hosts remain private. The packages that are released to npm are listed in `release-packages.json`.

## Running a Subset tool

Every Subset command-line tool runs through one command, `subset`:

```sh
npm install -g subset.dev   # installs the subset command
subset                      # lists the tools
subset usage status         # runs a tool; arguments after its name go to the tool
```

`npx subset.dev <tool> ...` works without installing (for example `npx subset.dev usage status`). A tool runs this way once its npm package is published, or, for a command bundled in a Mac app, from a Developer ID-signed release of the app; until then, its README gives the command for a build of this repository. Agent skills and MCP configs use `npx -y subset.dev <tool>`. See [`packages/subset-dev`](packages/subset-dev/README.md) for the tools and commands.

## Development

Requires Node.js 22.13 or newer and npm 10.

```bash
npm ci
npm run dev
npm run check
npm run build
```

`npm run check` validates workspace ownership and runs the catalog and directory checks. `npm run build` builds packages before apps. The directory scaffold runs locally; this repository has no Cloudflare deployment configured yet.

## Architecture rules

See [AGENTS.md](AGENTS.md) for the architecture, reuse, security, validation, and release rules, and [docs/architecture.md](docs/architecture.md) for the current stack and delivery decisions. The main boundary is that a capability's data and operations cannot depend on its standalone app shell. Nucleum and Outright integrate through explicit adapters. System permissions stay in native hosts. Agent hosts render registered views from structured tool results rather than executing arbitrary model-generated UI code.

Before implementing auth, billing, storage, uploads, MCP, UI primitives, or observability, inspect the matching package in [`superfunctions-dev`](../superfunctions-dev) and reuse a compatible published package or supported interface where practical. Do not copy Superfunctions source into Subset. Record the choice and any gap in the capability's README.

## Current status

The monorepo and directory are an initial scaffold. The [usage dashboard](packages/usage/README.md) is published on npm as its local CLI, [`@subset.dev/usage`](packages/usage-cli/README.md) (with an MCP server, `subset usage mcp`); no hosted web, embed or agent-view surface is verified. The published downloads are [Breaks 0.1.1 for macOS](native/breaks/README.md#release-macos) and [Screenshot 1.0.0 for macOS](native/screenshot/README.md#release-macos), and `subset.dev` deployment has not been configured. [Minutes](packages/minutes/README.md), a meeting-recorder bot, runs as `subset minutes` (the `@subset.dev/minutes` CLI, prepared for npm but not published) and as a [macOS app](native/minutes/README.md) that runs the same CLI; neither has joined a live meeting in verification. A local [M Graph macOS capture spike](native/mgraph/README.md) tests Accessibility collection and development packaging without adding a catalog availability claim. Pilot requirements and delivery plans are tracked in [SET-1: usage dashboard](https://linear.app/21n/issue/SET-1/pilot-a-reusable-usage-status-dashboard) and [SET-2: PDF annotation and review](https://linear.app/21n/issue/SET-2/pilot-reusable-pdf-annotation-and-agent-review).

## License

[MIT](LICENSE)
