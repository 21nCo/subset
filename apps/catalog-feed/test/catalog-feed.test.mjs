// The catalog-feed workflow's security and publishing contract (docs/catalog-feed.md), read from the files CI and
// Cloudflare use: the generate job holds no secret, only the deploy job reaches the Cloudflare token and only after
// generate, a dry run never deploys, and an invalid feed stops the run.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const workflow = parse(readFileSync(path.join(repoRoot, '.github/workflows/catalog-feed.yml'), 'utf8'));
const { generate, deploy } = workflow.jobs;
const fixtures = path.join(repoRoot, 'packages/catalog/feed/fixtures');
const checkFeed = path.join(appDir, 'check-feed.mjs');
const checkPublished = path.join(appDir, 'check-published.mjs');
const FEED_PATH = 'apps/catalog-feed/public/catalog/v1.json';

const text = (value) => JSON.stringify(value);
const stepIndex = (job, predicate, label) => {
  const index = job.steps.findIndex(predicate);
  assert.notEqual(index, -1, `missing step: ${label}`);
  return index;
};
const runs = (fragment) => (step) => typeof step.run === 'string' && step.run.includes(fragment);
const uses = (action) => (step) => typeof step.uses === 'string' && step.uses.startsWith(`${action}@`);
// GitHub's path filter globs: `**` crosses directories, `*` does not.
const globMatches = (glob, file) =>
  new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*|\*/g, (star) => (star === '**' ? '.*' : '[^/]*'))}$`).test(file);

test('runs on catalog changes to dev and main, releases, macOS release runs, a daily schedule, by hand, and as a dry run for pull requests', () => {
  const on = workflow.on;
  assert.deepEqual(on.push.branches, ['dev', 'main']);
  for (const required of ['packages/catalog/**', 'native/*/macos-release.json', 'release-packages.json']) {
    assert.ok(on.push.paths.includes(required), `push paths include ${required}`);
  }
  assert.deepEqual(on.release.types, ['published', 'edited', 'deleted']);
  // Beta pre-releases are created with release-macos.yml's workflow token, which fires no release event.
  const releaseWorkflow = parse(readFileSync(path.join(repoRoot, '.github/workflows/release-macos.yml'), 'utf8'));
  assert.deepEqual(on.workflow_run, { workflows: [releaseWorkflow.name], types: ['completed'] });
  assert.equal(generate.if, "github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success'");
  assert.equal(on.schedule.length, 1);
  assert.match(on.schedule[0].cron, /^\d+ \d+ \* \* \*$/, 'once a day');
  assert.equal(on.workflow_dispatch.inputs.dry_run.type, 'boolean');
  assert.deepEqual(on.pull_request.paths, on.push.paths);
  assert.equal(globMatches('packages/catalog/**', 'packages/catalog/feed/catalog.schema.json'), true);
  assert.equal(globMatches('packages/*/package.json', 'packages/a/b/package.json'), false);
  assert.equal(on.pull_request_target, undefined, 'no pull request run gets the base repository\'s secrets');
});

test('a change to anything the generator reads starts a run', () => {
  const generator = readFileSync(path.join(repoRoot, 'scripts/catalog-feed.mjs'), 'utf8');
  const localImports = [...generator.matchAll(/from '(\.\.?\/[^']+)'/g)].map(([, specifier]) => path.posix.join('scripts', specifier));
  assert.ok(localImports.includes('scripts/release-macos.mjs'));
  // The generator reads each release target's package.json: its name and bin decide whether it is listed as a tool.
  const targets = JSON.parse(readFileSync(path.join(repoRoot, 'release-packages.json'), 'utf8')).map((target) => `${target.path}/package.json`);
  assert.ok(targets.length > 0);
  // The root package.json and lockfile decide the wrangler generate builds the Worker with and the deploy job installs.
  const inputs = ['scripts/catalog-feed.mjs', ...localImports, ...targets, 'release-packages.json', 'native/breaks/macos-release.json', 'packages/catalog/src/index.ts', 'apps/catalog-feed/wrangler.jsonc', 'package.json', 'package-lock.json'];
  for (const paths of [workflow.on.push.paths, workflow.on.pull_request.paths]) {
    for (const file of inputs) assert.ok(paths.some((glob) => globMatches(glob, file)), `${file} is in the path filters`);
  }
});

test('the generate job has no secrets, environment or write access', () => {
  assert.doesNotMatch(text(generate), /secrets\./, 'generate references no secret');
  assert.doesNotMatch(text(generate), /CLOUDFLARE/);
  assert.equal(generate.environment, undefined);
  assert.deepEqual(generate.permissions, { contents: 'read' });
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.env, undefined, 'no workflow-level env reaches generate');
  assert.equal(generate.env, undefined);
  for (const step of generate.steps.filter(uses('actions/checkout'))) assert.equal(step.with['persist-credentials'], false);
});

test('only the deploy job gets the Cloudflare token, after generate and never in a dry run', () => {
  assert.deepEqual([deploy.needs].flat(), ['generate']);
  // One run per account, each in the environment that holds that account's token.
  assert.equal(deploy.environment.name, '${{ matrix.environment }}');
  assert.equal(deploy.environment.url, '${{ matrix.url }}');
  assert.equal(deploy.strategy['fail-fast'], false, 'a failed deploy to one account does not stop the other');
  assert.deepEqual(deploy.strategy.matrix, {
    include: [
      { environment: 'catalog-feed', url: 'https://subset.21n.dev/catalog/v1.json', config: 'wrangler.jsonc' },
      { environment: 'catalog-feed-production', url: 'https://catalog.subset.dev/catalog/v1.json', config: 'wrangler.production.jsonc' }
    ]
  });
  assert.equal(deploy.if, "github.event_name != 'pull_request' && !inputs.dry_run");
  assert.deepEqual(deploy.permissions, { contents: 'read' });
  const tokenSteps = deploy.steps.filter((step) => /secrets\./.test(text(step)));
  assert.equal(tokenSteps.length, 1, 'one step sees a secret');
  assert.deepEqual(tokenSteps[0].env.CLOUDFLARE_API_TOKEN, '${{ secrets.CLOUDFLARE_API_TOKEN }}');
  assert.equal(tokenSteps[0].env.WRANGLER_CONFIG, '${{ matrix.config }}');
  assert.match(tokenSteps[0].run, /wrangler deploy --config "\$WRANGLER_CONFIG"\s*$/);
  assert.doesNotMatch(tokenSteps[0].run, /--dry-run/);
  const otherJobs = Object.entries(workflow.jobs).filter(([name]) => name !== 'deploy');
  for (const [name, job] of otherJobs) assert.doesNotMatch(text(job), /secrets\./, `${name} references no secret`);
});

test('the deploy job deploys exactly the feed generate validated, installing no build code', () => {
  const steps = deploy.steps;
  const checkoutIndex = stepIndex(deploy, uses('actions/checkout'), 'checkout');
  assert.equal(steps.filter(uses('actions/checkout')).length, 1);
  assert.equal(steps[checkoutIndex].with.ref, 'dev', 'the token\'s job checks out dev by name');
  assert.equal(steps[checkoutIndex].with['persist-credentials'], false);
  const commit = stepIndex(deploy, runs('git rev-parse HEAD'), 'commit check');
  assert.equal(steps[commit].env.EXPECTED_COMMIT, '${{ needs.generate.outputs.commit }}');
  const download = stepIndex(deploy, uses('actions/download-artifact'), 'download');
  assert.equal(`${steps[download].with.path}/v1.json`, FEED_PATH);
  const verify = stepIndex(deploy, runs('sha256sum --check'), 'sha256 check');
  assert.equal(steps[verify].env.EXPECTED_SHA256, '${{ needs.generate.outputs.sha256 }}');
  const install = stepIndex(deploy, runs('npm ci'), 'install');
  assert.match(steps[install].run, /--workspace=@subset\.dev\/catalog-feed/);
  assert.match(steps[install].run, /--ignore-scripts/);
  assert.match(steps[install].run, /--include-workspace-root=false/);
  const release = stepIndex(deploy, (step) => /secrets\./.test(text(step)), 'deploy');
  assert.ok(checkoutIndex < commit && commit < install, 'the commit is checked before anything is installed');
  assert.ok(download < verify && verify < release && install < release, 'the checks come before the deploy');
  // No step runs the generator or an npm script; the commit check only names the generator as a path to compare.
  const beforeDeploy = steps.slice(0, release).filter((_, index) => index !== commit);
  assert.equal(beforeDeploy.some((step) => /npm run|catalog-feed\.mjs/.test(text(step))), false);
  assert.doesNotMatch(steps[commit].run, /\b(npm|npx|node)\b/, 'the commit check runs only git');
});

test('the generate job validates the feed and builds the Workers before handing the feed on', () => {
  const steps = generate.steps;
  const build = stepIndex(generate, runs('scripts/catalog-feed.mjs --out'), 'generate');
  const feedStep = steps[build];
  assert.match(feedStep.run, new RegExp(`feed=${FEED_PATH.replaceAll('.', '\\.')}\\n`));
  const check = feedStep.run.indexOf('check-feed.mjs "$feed"');
  assert.ok(check > feedStep.run.indexOf('scripts/catalog-feed.mjs --out'), 'checked after it is written');
  assert.ok(check < feedStep.run.indexOf('sha256sum'), 'hashed after it is checked');
  assert.equal(feedStep.id, 'feed');
  assert.equal(generate.outputs.sha256, '${{ steps.feed.outputs.sha256 }}');
  assert.equal(generate.outputs.commit, '${{ steps.feed.outputs.commit }}');
  const dryRun = stepIndex(generate, runs('wrangler deploy --dry-run'), 'wrangler dry run');
  assert.equal(steps[dryRun]['working-directory'], 'apps/catalog-feed');
  for (const { config } of deploy.strategy.matrix.include) assert.ok(steps[dryRun].run.split('\n').includes(`npx --no-install wrangler deploy --dry-run --config ${config}`), config);
  // In every run, dry runs included: a change installed launchers would refuse fails its own pull request.
  const published = stepIndex(generate, runs('check-published.mjs'), 'published launcher check');
  assert.equal(steps[published].if, undefined);
  assert.match(steps[published].run, /npm pack subset\.dev@latest --ignore-scripts /);
  assert.ok(steps[published].run.includes(`check-published.mjs ${FEED_PATH} `));
  assert.ok(build < published && published < dryRun);
  const upload = stepIndex(generate, uses('actions/upload-artifact'), 'upload');
  assert.equal(steps[upload].with.path, FEED_PATH);
  assert.ok(build < dryRun && dryRun < upload);
});

// Evaluates the subset of GitHub's expression syntax the workflow's run conditions and concurrency group use:
// context properties, string literals, ==, !=, !, &&, || and format(). GitHub compares strings case-insensitively;
// the cases below differ by more than case.
const evaluate = (expression, { event, ref = 'refs/heads/dev', conclusion, dryRun }) => {
  const js = expression
    .replace(/\s+/g, ' ')
    .replace(/'[^']*'|==|!=/g, (token) => (token === '==' ? '===' : token === '!=' ? '!==' : token));
  assert.doesNotMatch(js.replace(/'[^']*'/g, "''"), /[^\w\s.'()!=&|,]/, `unexpected syntax in ${expression}`);
  const github = { event_name: event, ref, run_id: '42', sha: 'abc', event: { workflow_run: { conclusion } } };
  const inputs = event === 'workflow_dispatch' ? { dry_run: dryRun ?? false } : {};
  const format = (pattern, ...args) => pattern.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)]));
  return new Function('github', 'inputs', 'format', `return (${js});`)(github, inputs, format);
};
const inside = (template) => {
  const match = /^([^$]*)\$\{\{(.*)\}\}$/s.exec(template);
  assert.ok(match, `one expression in ${template}`);
  return [match[1], match[2]];
};

test('only a run that can deploy joins the deploy group; the rest never wait for or replace a pending deploy', () => {
  const [prefix, groupExpression] = inside(workflow.concurrency.group);
  assert.equal(workflow.concurrency['cancel-in-progress'], false, 'a running deploy is never cancelled');
  assert.equal(generate.concurrency, undefined, 'the group is workflow-wide, so an older generate never deploys last');
  assert.equal(deploy.concurrency, undefined);
  const guard = generate.steps[0];
  assert.match(guard.run, /exit 1/);
  const cases = [
    { event: 'push', ref: 'refs/heads/dev' },
    { event: 'push', ref: 'refs/heads/main' },
    { event: 'release', ref: 'refs/tags/v1' },
    { event: 'schedule' },
    { event: 'workflow_run', conclusion: 'success' },
    { event: 'workflow_run', conclusion: 'failure' },
    { event: 'workflow_run', conclusion: 'cancelled' },
    { event: 'workflow_dispatch', ref: 'refs/heads/dev' },
    { event: 'workflow_dispatch', ref: 'refs/heads/main' },
    { event: 'workflow_dispatch', ref: 'refs/heads/linear/set-228' },
    { event: 'workflow_dispatch', ref: 'refs/heads/dev', dryRun: true },
    { event: 'workflow_dispatch', ref: 'refs/heads/linear/set-228', dryRun: true },
    { event: 'pull_request', ref: 'refs/pull/9/merge' },
  ];
  let deploying = 0;
  for (const run of cases) {
    const canDeploy = Boolean(evaluate(generate.if, run) && !evaluate(guard.if, run) && evaluate(deploy.if, run));
    const group = prefix + evaluate(groupExpression, run);
    assert.equal(group, canDeploy ? 'catalog-feed-deploy' : 'catalog-feed-run-42', JSON.stringify(run));
    if (canDeploy) deploying += 1;
  }
  assert.equal(deploying, 7, 'push to dev and main, release, schedule, a successful release run and dispatch on dev and main');
});

test('deploys build dev; a dry run builds its own commit', () => {
  const dryRun = "(github.event_name == 'pull_request' || inputs.dry_run)";
  assert.equal(workflow['run-name'], `Catalog feed\${{ ${dryRun} && ' (dry run)' || '' }}`);
  const checkouts = generate.steps.filter(uses('actions/checkout'));
  assert.equal(checkouts.length, 2);
  const cases = [
    [{ event: 'push', ref: 'refs/heads/main' }, 'dev'],
    [{ event: 'release', ref: 'refs/tags/v1' }, 'dev'],
    [{ event: 'schedule' }, 'dev'],
    [{ event: 'workflow_run', conclusion: 'success' }, 'dev'],
    [{ event: 'workflow_dispatch', ref: 'refs/heads/main' }, 'dev'],
    [{ event: 'workflow_dispatch', ref: 'refs/heads/x', dryRun: true }, undefined],
    [{ event: 'pull_request', ref: 'refs/pull/9/merge' }, undefined],
  ];
  for (const [run, ref] of cases) {
    const chosen = checkouts.filter((step) => evaluate(step.if, run));
    assert.equal(chosen.length, 1, `one checkout for ${JSON.stringify(run)}`);
    // No ref: actions/checkout builds the commit the run was started on.
    assert.equal(chosen[0].with.ref, ref, JSON.stringify(run));
  }
});

test('no checkout takes its ref from an event or a job output', () => {
  const checkouts = Object.values(workflow.jobs).flatMap((job) => job.steps.filter(uses('actions/checkout')));
  assert.equal(checkouts.length, 3);
  for (const step of checkouts) {
    assert.ok(step.with.ref === undefined || step.with.ref === 'dev', `checkout ref ${step.with.ref}`);
    assert.equal(step.with['persist-credentials'], false);
  }
  // The checkout without a ref runs only in a dry run, which never reaches the deploy job.
  const unnamed = generate.steps.find((step) => uses('actions/checkout')(step) && step.with.ref === undefined);
  assert.equal(unnamed.if, "github.event_name == 'pull_request' || inputs.dry_run");
});

test('the deploy job deploys while dev keeps the inputs generate built from, and refuses once they change', () => {
  const check = deploy.steps.find(runs('git rev-parse HEAD'));
  const checkout = deploy.steps.find(uses('actions/checkout'));
  assert.equal(checkout.with['fetch-depth'], 0, 'the history between the built commit and dev is there');
  // The paths it compares are the ones that start a run, so a change it refuses always has its own run.
  const listed = [...check.run.split('inputs=(')[1].split(')')[0].matchAll(/'([^']+)'/g)].map(([, glob]) => glob);
  assert.deepEqual(listed, workflow.on.push.paths);
  const dir = mkdtempSync(path.join(tmpdir(), 'catalog-feed-commit-'));
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    const commit = (file, content) => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), content);
      git('add', '-A');
      git('commit', '-q', '-m', file);
    };
    const runCheck = (expected) => spawnSync('bash', ['-e', '-c', check.run], { cwd: dir, encoding: 'utf8', env: { ...process.env, EXPECTED_COMMIT: expected } });
    git('init', '-q', '-b', 'dev');
    for (const file of ['apps/catalog-feed/wrangler.jsonc', 'packages/catalog/src/index.ts', 'packages/timer/package.json', 'packages/timer/src/x.ts', 'package.json', 'package-lock.json']) commit(file, 'built');
    const built = git('rev-parse', 'HEAD');
    assert.equal(runCheck(built).status, 0, 'dev has not moved');
    // Another loop's pushes, which start no run of this workflow.
    commit('packages/timer/src/x.ts', 'other loop');
    commit('packages/timer/src/y.ts', 'other loop');
    commit('packages/timer/README.md', 'other loop');
    const unrelated = runCheck(built);
    assert.equal(unrelated.status, 0, `dev moved outside the feed's paths: ${unrelated.stderr}`);
    // The lockfile and root package.json decide the wrangler the deploy job installs: generate's dry run built with
    // the ones it checked out, so a change to either is refused too, and its own run builds and deploys it.
    const changes = [
      ['apps/catalog-feed/wrangler.jsonc', 'the Worker'],
      ['packages/catalog/src/index.ts', 'the catalog'],
      ['packages/timer/package.json', 'a release target'],
      ['package-lock.json', 'the lockfile'],
      ['package.json', 'the root package.json'],
    ];
    for (const [file, label] of changes) {
      git('reset', '-q', '--hard', built);
      commit(file, 'changed');
      const moved = runCheck(built);
      assert.equal(moved.status, 1, `dev changed ${label}`);
      assert.match(moved.stderr, /not deploying/);
      assert.match(moved.stderr, new RegExp(file.replaceAll('.', '\\.')));
    }
    // Built from a commit dev no longer has (a rewritten dev), from nothing, or from something that is not a commit ID.
    git('reset', '-q', '--hard', built);
    git('checkout', '-q', '--orphan', 'other');
    commit('README.md', 'rewritten');
    const rewritten = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'dev');
    for (const expected of [rewritten, '', 'HEAD', `--${built}`]) assert.equal(runCheck(expected).status, 1, `built from '${expected}'`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('one Worker per account serves the same files: subset.21n.dev on 21n-dev, catalog.subset.dev on 21n', () => {
  // The configurations have only whole-line comments.
  const read = (name) => JSON.parse(readFileSync(path.join(appDir, name), 'utf8').split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n'));
  const targets = {
    'wrangler.jsonc': { account_id: 'c801efc2879825babdb9b2534199c4dd', routes: [{ pattern: 'subset.21n.dev', custom_domain: true }] },
    'wrangler.production.jsonc': { account_id: '1befb9044360e6ea040ea5038f8ddb5a', routes: [{ pattern: 'catalog.subset.dev', custom_domain: true }] }
  };
  for (const [name, target] of Object.entries(targets)) {
    const config = read(name);
    assert.equal(config.main, undefined, 'static assets only');
    assert.equal(config.assets.directory, './public');
    assert.equal(path.join('apps/catalog-feed', config.assets.directory, 'catalog/v1.json'), FEED_PATH);
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    // Nothing else differs between the two.
    assert.deepEqual(config, { ...read('wrangler.jsonc'), ...target }, name);
  }

  const headers = readFileSync(path.join(appDir, 'public/_headers'), 'utf8').trim().split('\n');
  assert.equal(headers[0], '/catalog/v1.json');
  assert.deepEqual(headers.slice(1).map((line) => line.trim()).sort(), ['Cache-Control: max-age=300', 'Content-Type: application/json']);
});

test('check-feed accepts every valid fixture and refuses every invalid one, so an invalid feed stops the run', () => {
  const files = readdirSync(fixtures).filter((name) => name.startsWith('catalog-'));
  assert.ok(files.some((name) => name.startsWith('catalog-valid-')) && files.some((name) => name.startsWith('catalog-invalid-')));
  for (const name of files) {
    const result = spawnSync(process.execPath, [checkFeed, path.join(fixtures, name)], { encoding: 'utf8' });
    if (name.startsWith('catalog-valid-')) {
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      assert.match(result.stdout, /^subset\.catalog@1 generated \S+: \d+ apps \(.*\), \d+ tools \(.*\), \d+ bytes\n$/);
    } else {
      assert.equal(result.status, 1, `${name} is refused`);
      assert.match(result.stderr, /is not a valid subset\.catalog@1 feed/);
      assert.equal(result.stdout, '');
    }
  }
});

test('check-published refuses a feed the published launcher would refuse, such as one with an added field', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catalog-feed-published-'));
  try {
    const launcher = (version, schema) => {
      const folder = path.join(dir, `launcher-${version}${schema ? '' : '-bare'}`);
      mkdirSync(path.join(folder, 'src/schemas'), { recursive: true });
      writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'subset.dev', version }));
      if (schema) writeFileSync(path.join(folder, 'src/schemas/catalog.schema.json'), schema);
      return folder;
    };
    const schema = readFileSync(path.join(repoRoot, 'packages/subset-dev/src/schemas/catalog.schema.json'), 'utf8');
    const valid = path.join(fixtures, 'catalog-valid-live-and-beta.json');
    const added = path.join(dir, 'added.json');
    const feed = JSON.parse(readFileSync(valid, 'utf8'));
    feed.tools[0].integrity = 'added';
    writeFileSync(added, JSON.stringify(feed));
    const check = (...args) => spawnSync(process.execPath, [checkPublished, ...args], { encoding: 'utf8' });

    const accepted = check(valid, launcher('0.2.0', schema));
    assert.deepEqual([accepted.status, accepted.stdout], [0, 'subset.dev 0.2.0 accepts the feed\n'], accepted.stderr);
    const refused = check(added, launcher('0.2.0', schema));
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /subset\.dev 0\.2\.0, the published launcher, would refuse .*added\.json:\n {2}\/tools\/0 must NOT have additional properties \(integrity\)/);
    // Launchers before 0.2.0 read no feed; a later one without its schema is refused, not skipped.
    assert.equal(check(added, launcher('0.1.2')).status, 0);
    assert.equal(check(valid, launcher('0.2.1')).status, 1);
    assert.equal(check(valid, launcher('1.0.0')).status, 1);
    assert.equal(check(valid, launcher('0.3.0', '{"type":"nothing"}')).status, 1);
    assert.equal(check(valid, dir).status, 1, 'not a package');
    assert.equal(check(valid).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check-feed refuses a missing, empty or non-JSON file and needs exactly one argument', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catalog-feed-'));
  try {
    const empty = path.join(dir, 'empty.json');
    const html = path.join(dir, 'html.json');
    writeFileSync(empty, '');
    writeFileSync(html, '<html></html>');
    for (const file of [path.join(dir, 'missing.json'), empty, html]) {
      assert.equal(spawnSync(process.execPath, [checkFeed, file]).status, 1, file);
    }
    assert.equal(spawnSync(process.execPath, [checkFeed]).status, 2);
    assert.equal(spawnSync(process.execPath, [checkFeed, empty, html]).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the public folder commits only the headers file; the feed itself is generated', () => {
  const tracked = execFileSync('git', ['ls-files', 'public'], { cwd: appDir, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(tracked, ['public/_headers']);
});

test('without the Cloudflare token the deploy job only leaves a notice', () => {
  assert.equal(deploy.env.HAS_CLOUDFLARE_TOKEN, "${{ secrets.CLOUDFLARE_API_TOKEN != '' }}");
  const [notice, ...rest] = deploy.steps;
  assert.equal(notice.if, "env.HAS_CLOUDFLARE_TOKEN != 'true'");
  assert.match(notice.run, /::notice /);
  assert.equal(notice.env.DEPLOY_ENVIRONMENT, '${{ matrix.environment }}', 'names the environment without a token');
  for (const step of rest) assert.equal(step.if, "env.HAS_CLOUDFLARE_TOKEN == 'true'", step.name);
});
