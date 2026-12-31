#!/usr/bin/env node
// Checks the feed file against the schema shipped in a published subset.dev, unpacked at <package folder>: installed
// launchers refuse a feed their own copy of the closed schema does not allow, so a field added to subset.catalog@1 would
// stop every one of them from reading the catalog. The package's files are only read, never run.
//   node apps/catalog-feed/check-published.mjs <feed.json> <package folder>
// Exits 1, listing the problems, when that launcher would refuse the feed, or when its schema cannot be found or used.
// Launchers before 0.2.0 read no feed, so there is nothing to check for them.
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const [file, folder, ...rest] = process.argv.slice(2);
if (!file || !folder || rest.length > 0) {
  console.error('Usage: node apps/catalog-feed/check-published.mjs <feed.json> <package folder>');
  process.exit(2);
}
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const readJson = (name) => {
  try {
    return JSON.parse(readFileSync(name, 'utf8'));
  } catch (error) {
    return fail(`cannot read ${name}: ${error.message}`);
  }
};

const feed = readJson(file);
const { name, version } = readJson(path.join(folder, 'package.json'));
const parts = /^(\d+)\.(\d+)\.\d+(?:-|$)/.exec(version);
if (name !== 'subset.dev' || !parts) fail(`${folder} is not a published subset.dev`);
if (Number(parts[1]) === 0 && Number(parts[2]) < 2) {
  console.log(`subset.dev ${version} reads no catalog feed; nothing to check`);
  process.exit(0);
}
let validate;
try {
  validate = new Ajv2020({ allErrors: true, strict: true }).compile(readJson(path.join(folder, 'src/schemas/catalog.schema.json')));
} catch (error) {
  fail(`the catalog schema of subset.dev ${version} cannot be used: ${error.message}`);
}
if (!validate(feed)) {
  const problems = validate.errors.map((error) => `${error.instancePath || '/'} ${error.message}${error.params?.additionalProperty ? ` (${error.params.additionalProperty})` : ''}`);
  fail(`subset.dev ${version}, the published launcher, would refuse ${file}:\n  ${problems.join('\n  ')}`);
}
console.log(`subset.dev ${version} accepts the feed`);
