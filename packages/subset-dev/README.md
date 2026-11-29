# subset.dev

[Subset](https://github.com/21nCo/subset) is a growing directory of small, focused apps from 21n: a local AI usage
dashboard, multi-timers, a meeting notetaker and more. Each app is useful on its own; some can also be embedded in
21n products or used by an AI agent, depending on the app and its release. Subset is in alpha.

`subset.dev` is Subset's front door on npm: a launcher for the Subset command-line tools. `npx subset.dev usage` runs
`@subset.dev/usage`, so you do not have to type the scoped package name. Installed, its command is `subset`.

## Use

Requires Node.js 22 or later.

```sh
npx subset.dev                      # list the tools
npx subset.dev usage                # same as npx @subset.dev/usage
npx subset.dev usage status         # arguments after the tool name go to the tool unchanged
npx subset.dev timer --help         # the tool's own help
npx subset.dev usage@beta           # latest, beta, next or an exact version (default: latest)
```

With `npm install -g subset.dev`, the same commands are `subset usage`, `subset usage status`, and so on. Note that `npx subset` (without `.dev`) runs a different, unrelated npm package.

| Tool | Runs |
| --- | --- |
| `usage` | `subset-usage` from [`@subset.dev/usage`](https://www.npmjs.com/package/@subset.dev/usage): a local dashboard and CLI for AI subscription usage |
| `timer` | `subset-timer` from `@subset.dev/timer`: multi-timers and interval workouts with sound and notifications |
| `minutes` | `subset-minutes` from `@subset.dev/minutes`: a notetaker bot for Google Meet or Zoom that keeps the audio locally |

`usage` is on npm today; `timer` and `minutes` are listed ahead of their first npm release, so running them from the
public registry fails until they are published.

`subset --help` and `subset --version` show the launcher's own help and version.

## How it works

`subset <tool>[@<version>] [arguments...]` first asks npm for the tool: `npm exec --yes --package=@subset.dev/<tool>@<version>` fetches it into npm's cache (or uses a local install that satisfies the version) and reports the `PATH` it would run it with. The launcher takes the tool's bin from the first `node_modules/.bin` folder on that `PATH` that holds the package, and loads that ES module into its own Node.js process, as if Node.js had been started on it. The launcher has no dependencies, so `npx subset.dev usage` downloads only the launcher and the one tool you run, and npm caches both.

npm runs as the `npm-cli.js` of the npm that started the launcher (through `npm_execpath`), or otherwise as `npm` from `PATH`; on Windows it is always `npm-cli.js` (from the first `PATH` folder that holds both `npm.cmd` and `node_modules\npm\bin\npm-cli.js`, or else the npm installed with Node.js), never `cmd.exe`. No shell is involved, so arguments such as `%PATH%` or a path ending in `\` reach the tool unchanged.

Because the tool runs in the launcher's own process, there is no second process to pass signals on: Ctrl-C, a hangup or a SIGTERM reaches the tool once, whether it is sent to the process or to its whole process group, and the tool reads the terminal and sets the exit code itself.

The version is a dist-tag the release workflow publishes (`latest`, `beta`, `next`) or an exact version (`0.2.0`, `0.2.0-beta.3`). The launcher refuses ranges (including tag-like ones such as `x` or `v1`) and other npm specs, so an argument cannot turn into an npm option or a file, URL or git dependency. Unknown tools exit with code 2 without starting npm.

## Development

To add a tool, add the published package and its bin to `src/tools.mjs`. `npm run check` fails if a published
package with a `bin` is missing from the list, or if an entry names a package or bin that does not exist.

The launcher uses no Superfunctions packages: it is a dispatcher with no auth, storage, MCP or UI. Source:
[packages/subset-dev](https://github.com/21nCo/subset/tree/subset-dev-v0.1.2/packages/subset-dev) (this release).

## Packages

`subset.dev` is the launcher only; each tool is its own scoped package, which the launcher runs for you.

| Package | What it is |
| --- | --- |
| `subset.dev` | The `subset` launcher |
| `@subset.dev/usage` | The `subset-usage` command: AI subscription usage dashboard and CLI |
| `@subset.dev/timer` | The `subset-timer` command (not published yet) |
| `@subset.dev/minutes` | The `subset-minutes` command (not published yet) |

## License

MIT
