// Bundles the CLI with the private packages @subset.dev/usage-core and @subset.dev/local-access inlined, copies the built
// dashboard from apps/usage/dist into web/, and the single-file MCP App view (SET-105) from
// apps/usage/dist/mcp-app/dashboard.html into mcp-app/. The MCP server and @mcpfn/core, which only `subset-usage mcp`
// loads, go to dist/mcp-server.mjs, and code both use to dist/common.mjs. @secfn/keychain, loaded for the first pasted
// key, goes to dist/keychain.mjs. Two dependencies stay outside: @devroll/dev, which starts helper programs from its own
// files and only `serve` loads, and the optional @napi-rs/keyring, whose native part npm installs for each system. dist/THIRD_PARTY_NOTICES.md carries the licences of the packages bundled into it.
import { builtinModules } from 'node:module';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';
import { notices } from './notices.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const webSource = fileURLToPath(new URL('../../../apps/usage/dist/', import.meta.url));
// The MCP App build writes into apps/usage/dist; it is served as a ui:// resource, not by `serve`.
const mcpAppSource = `${webSource}mcp-app/`;
const versionTag = async () => `<meta name="subset-usage-version" content="${JSON.parse(await readFile(`${root}package.json`, 'utf8')).version}" />`;
const exists = (path) => stat(path).then(() => true, () => false);

if (process.argv.includes('--check')) {
  // prepack runs the build first, then this check refuses to pack an incomplete package.
  const files = ['dist/cli.mjs', 'dist/mcp-server.mjs', 'dist/keychain.mjs', 'dist/THIRD_PARTY_NOTICES.md', 'web/index.html', 'mcp-app/dashboard.html'];
  const present = await Promise.all(files.map((file) => exists(`${root}${file}`)));
  const missing = files.filter((_, index) => !present[index]);
  if (missing.length) { console.error(`Missing ${missing.join(', ')}. Run npm run build at the repository root first.`); process.exit(1); }
  if (!(await readFile(`${root}web/index.html`, 'utf8')).includes(await versionTag())) { console.error('web/index.html does not name this version.'); process.exit(1); }
  const head = (await readFile(`${root}dist/cli.mjs`, 'utf8')).slice(0, 40);
  if (!head.startsWith('#!/usr/bin/env node')) { console.error('dist/cli.mjs has no shebang.'); process.exit(1); }
  const chunks = (await readdir(`${root}dist`)).filter((name) => name.endsWith('.mjs'));
  const sources = await Promise.all(chunks.map((name) => readFile(`${root}dist/${name}`, 'utf8')));
  // Code lines only: a kept JSDoc type such as import('@subset.dev/usage-core').UsageStatus is not an import,
  // and neither is the string "from" (a schema's property name).
  const code = (source) => source.split('\n').filter((line) => !/^\s*(?:\*|\/\/)/.test(line)).join('\n');
  if (sources.some((source) => /(?:(?<!["'])\bfrom|\bimport\()\s*["'](?!node:|@devroll\/dev\/proxy\/attach["']|@napi-rs\/keyring["'])[^."'/]/.test(code(source)))) { console.error('dist/ still imports a package; bundle it instead.'); process.exit(1); }
  process.exit(0);
}

await rm(`${root}dist`, { recursive: true, force: true });
const { output } = await build({
  input: { cli: `${root}src/server.mjs` },
  platform: 'node',
  external: [/^node:/, '@devroll/dev/proxy/attach', '@napi-rs/keyring'],
  // Bundled packages (the MCP SDK) import some built-ins without the node: prefix.
  plugins: [{ name: 'node-prefix', resolveId: (id) => (builtinModules.includes(id) ? { id: `node:${id}`, external: true } : null) }],
  output: {
    dir: `${root}dist`,
    format: 'esm',
    entryFileNames: '[name].mjs',
    chunkFileNames: (chunk) => (!chunk.isDynamicEntry ? 'common.mjs' : chunk.facadeModuleId === `${root}src/mcp.mjs` ? 'mcp-server.mjs' : 'keychain.mjs'),
    banner: (chunk) => (chunk.isEntry ? '#!/usr/bin/env node' : ''),
  },
});
// The chunk names above hold only while the MCP server and the keychain are the dynamic entries and the rest of
// the shared code is one chunk; anything else would give two chunks one name.
const chunks = output.filter((item) => item.type === 'chunk' && !item.isEntry);
const loaded = chunks.filter((chunk) => chunk.isDynamicEntry).map((chunk) => chunk.facadeModuleId);
if (loaded.length !== 2 || !loaded.includes(`${root}src/mcp.mjs`) || !loaded.some((id) => /[\\/]@secfn[\\/]keychain[\\/]/.test(id)) || chunks.length > 3) {
  console.error(`Expected dist/mcp-server.mjs from src/mcp.mjs, dist/keychain.mjs from @secfn/keychain and at most one shared chunk; got ${chunks.map((chunk) => chunk.facadeModuleId ?? chunk.name).join(', ')}.`);
  process.exit(1);
}
await writeFile(`${root}dist/THIRD_PARTY_NOTICES.md`, await notices(output));
if (!(await exists(`${webSource}index.html`)) || !(await exists(`${mcpAppSource}dashboard.html`))) { console.error('apps/usage/dist or its mcp-app/dashboard.html is missing. Build @subset.dev/usage-web first.'); process.exit(1); }
await rm(`${root}web`, { recursive: true, force: true });
await mkdir(`${root}web`, { recursive: true });
await cp(webSource, `${root}web`, { recursive: true, filter: (source) => !`${source}/`.startsWith(mcpAppSource) });
// The page names the version it was installed with, so that it can tell when an older program still serves it.
const page = await readFile(`${root}web/index.html`, 'utf8');
const tag = await versionTag();
if (!page.includes('<head>')) { console.error('apps/usage/dist/index.html has no <head>.'); process.exit(1); }
await writeFile(`${root}web/index.html`, page.replace('<head>', () => `<head>${tag}`));
await rm(`${root}mcp-app`, { recursive: true, force: true });
await mkdir(`${root}mcp-app`, { recursive: true });
await cp(`${mcpAppSource}dashboard.html`, `${root}mcp-app/dashboard.html`);
