// Called from upstream.sh after testing. Read files as committed, before
// Aiken's automatic refresh of lockfile etags in the temporary tree.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [, , repo, sha, uplcCommit, dir] = process.argv;
const read = file => readFileSync(join(dir, file), 'utf8');
const load = file => JSON.parse(read(file));
const digest = data => createHash('sha256').update(data).digest('hex');
const original = name =>
  execFileSync('git', ['-C', repo, 'show', `${sha}:${name}`], { maxBuffer: 2000000 });
const locks = Object.fromEntries(
  [
    'aiken.toml',
    'aiken.lock',
    'plutus.json',
    'LICENSE',
    'offchain/bun.lock',
    'offchain/package.json',
    'offchain/package-lock.json',
    'offchain/LICENSE',
  ].map(name => [name, digest(original(name))]),
);
const scripts = file => {
  const blueprint = load(file);
  return {
    sha256: digest(read(file)),
    hashes: Object.fromEntries(blueprint.validators.map(v => [v.title.split('.')[0], v.hash])),
  };
};
const sdk = load('pinned/offchain/package.json');
const resolved = {};
for (const name of [
  ...Object.keys(sdk.dependencies),
  '@blaze-cardano/tx',
  'uplc-node',
  'typescript',
  'tsdown',
]) {
  const path = `pinned/offchain/node_modules/${name}`;
  const pkg = load(`${path}/package.json`);
  const license = ['LICENSE', 'LICENSE.txt'].find(x => existsSync(join(dir, path, x)));
  const text = license ? read(`${path}/${license}`) : null;
  resolved[name] = {
    version: pkg.version,
    license: pkg.license ?? (text?.includes('Apache License') ? 'Apache-2.0' : null),
    licenseSha256: text && digest(text),
  };
}
const result = load('comparison.json');
assert.equal(result.summary.passed, 7);
assert.equal(digest(read('pinned/plutus.json')), locks['plutus.json']);
const log = read('sdk.log');
assert.match(log, /\b165 pass\b/);
assert.match(log, /\b0 fail\b/);
assert.match(log, /\b322 expect\(\) calls/);
assert.match(log, /165 tests across 22 files/);
const report = {
  source: 'https://github.com/SundaeSwap-finance/cosponsor-contracts',
  commit: sha,
  originalSha256: locks,
  compiler: load('pinned/plutus.json').preamble.compiler,
  original: {
    fuzz: 'main',
    check: read('status-check').trim(),
    build: read('status-build').trim(),
  },
  comparison: {
    stdlib: 'v2.2.0',
    mpf: '2.0.1',
    fuzz: 'v2.2.0',
    manifest: digest(read('pinned/aiken.toml')),
    lock: digest(read('pinned/aiken.lock')),
    seed: result.seed,
    summary: result.summary,
    silent: scripts('silent.json'),
    verbose: scripts('pinned/plutus.json'),
  },
  offchain: {
    name: sdk.name,
    version: sdk.version,
    license: sdk.license,
    bun: '1.2.22',
    node: process.version,
    npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
    uplcCommit,
    build: 'pass',
    tests: 165,
    failed: 0,
    expectations: 322,
    files: 22,
    resolved,
  },
};
writeFileSync(join(dir, 'upstream.json'), `${JSON.stringify(report, null, 2)}\n`);
