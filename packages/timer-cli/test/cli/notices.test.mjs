import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { notices } from '../../scripts/notices.mjs';

const SDK = '@modelcontextprotocol/sdk';

/** A temporary install tree; `add` writes a package, with a licence file unless `licence` is false, at a path below it. */
function tree(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stn-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const add = (at, name, version, { licence = true, ...manifest } = {}) => {
    const pkg = join(dir, at);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version, license: 'MIT', ...manifest }));
    if (licence) writeFileSync(join(pkg, 'LICENSE'), `${name} ${version} licence text`);
    return pkg;
  };
  /** @mcpfn/core 0.0.7 as npm ships it: no licence file, and the SDK pinned. */
  const addCore = (at = 'node_modules/@mcpfn/core') => add(at, '@mcpfn/core', '0.0.7', { licence: false, dependencies: { [SDK]: '1.32.2' } });
  /** The other packages it inlines, hoisted. */
  const addInlined = () => ({ zod: add('node_modules/zod', 'zod', '4.6.6'), converter: add('node_modules/zod-to-json-schema', 'zod-to-json-schema', '3.25.2') });
  return { dir, add, addCore, addInlined };
}

/** The rolldown output for one chunk bundling a module of each package directory. */
const bundling = (...dirs) => [{ modules: Object.fromEntries(dirs.map((dir) => [join(dir, 'dist/index.js'), {}])) }];
const headings = (text) => [...text.matchAll(/^## (.+)$/gm)].map(([, heading]) => heading);
const INLINED_ZOD = ['zod as inlined by @mcpfn/core 0.0.7 (MIT)', 'zod-to-json-schema as inlined by @mcpfn/core 0.0.7 (MIT)'];

test('the packages @mcpfn/core inlines are listed from the copies hoisted beside it', async (t) => {
  const { add, addCore, addInlined } = tree(t);
  const core = addCore();
  addInlined();
  add(`node_modules/${SDK}`, SDK, '1.32.2');
  const text = await notices(bundling(core));
  assert.deepEqual(headings(text), ['@mcpfn/core 0.0.7 (MIT)', `${SDK} 1.32.2 (MIT)`, ...INLINED_ZOD]);
  assert.match(text, /@modelcontextprotocol\/sdk 1\.32\.2 licence text/);
});

test('a copy of the SDK nested under @mcpfn/core wins over a different one at the root', async (t) => {
  const { add, addCore, addInlined } = tree(t);
  const core = addCore();
  addInlined();
  add(`node_modules/@mcpfn/core/node_modules/${SDK}`, SDK, '1.32.2');
  add(`node_modules/${SDK}`, SDK, '2.0.0');
  const text = await notices(bundling(core));
  assert.deepEqual(headings(text), ['@mcpfn/core 0.0.7 (MIT)', `${SDK} 1.32.2 (MIT)`, ...INLINED_ZOD]);
  assert.doesNotMatch(text, /2\.0\.0/);
});

test('the SDK is found for @mcpfn/core installed in a workspace package, and not listed without it; zod bundled itself keeps its version', async (t) => {
  const { add, addCore, addInlined } = tree(t);
  const core = addCore('packages/timer-cli/node_modules/@mcpfn/core');
  const { zod } = addInlined();
  add(`node_modules/${SDK}`, SDK, '1.32.2');
  assert.deepEqual(headings(await notices(bundling(core, zod))), ['@mcpfn/core 0.0.7 (MIT)', `${SDK} 1.32.2 (MIT)`, 'zod 4.6.6 (MIT)', INLINED_ZOD[1]]);
  assert.deepEqual(headings(await notices(bundling(zod))), ['zod 4.6.6 (MIT)']);
});

test('a missing SDK fails the notices, naming it and the package that needs it', async (t) => {
  const core = tree(t).addCore();
  await assert.rejects(notices(bundling(core)), (error) => error.message.startsWith(`Cannot find ${SDK}, a dependency of`) && error.message.includes(core));
});

test('a package that ships no licence file gets its checked upstream licence, and any other fails the notices', async (t) => {
  const { add } = tree(t);
  const schema = add('node_modules/@cfworker/json-schema', '@cfworker/json-schema', '4.1.1', { licence: false });
  const text = await notices(bundling(schema));
  assert.match(text, /Copyright \(c\) 2020 Jeremy Danyow\n\nPermission is hereby granted, free of charge/);
  const unlicensed = add('node_modules/unlicensed', 'unlicensed', '1.0.0', { licence: false });
  await assert.rejects(notices(bundling(unlicensed)), /unlicensed 1\.0\.0 ships no licence file/);
});
