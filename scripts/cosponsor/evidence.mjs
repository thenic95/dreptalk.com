// Compare the measured and compiled evidence. This does not grant acceptance
// or authorize signing. Never include a key, database, or environment file.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import blake from 'blakejs';
import { checkHundred, checkLedger } from './check-ledger.mjs';

const load = path => JSON.parse(readFileSync(path, 'utf8'));
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const manifest = paths => Object.fromEntries(paths.sort().map(p => [p, sha(p)]));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const serialize = x => `${JSON.stringify(x, null, 2)}\n`;
function tree(path) {
  const files = readdirSync(path, { recursive: true }).filter(
    x => x.endsWith('.ak') || x === 'aiken.toml' || x === 'LICENSE',
  );
  assert(files.length > 2);
  const items = Object.fromEntries(files.sort().map(name => [name, sha(join(path, name))]));
  return createHash('sha256').update(serialize(items)).digest('hex');
}
const lock = load('package-lock.json');
const libraries = [
  '@evolution-sdk/evolution',
  '@evolution-sdk/aiken-uplc',
  '@noble/curves',
  'zod',
  'esbuild',
  'blakejs',
  'bech32',
  'vitest',
  'astro',
  'react',
];
const versions = Object.fromEntries(
  libraries.map(name => {
    const { version, license, integrity } = lock.packages[`node_modules/${name}`];
    assert(version && license && integrity);
    assert.equal(load(`node_modules/${name}/package.json`).version, version);
    return [name, { version, license, integrity }];
  }),
);
const blueprint = load('cosponsor/plutus.json');
const template = load('src/lib/cosponsor/script.json');
assert.equal(blueprint.preamble.compiler.version, 'v1.1.17+c3a7fba');
assert.equal(blueprint.preamble.plutusVersion, 'v3');
assert(
  blueprint.validators.length >= 4 &&
    blueprint.validators.every(
      x => x.hash === template.hash && x.compiledCode === template.compiledCode,
    ),
);
assert.equal(
  blake.blake2bHex(Buffer.from(`03${template.compiledCode}`, 'hex'), undefined, 28),
  template.hash,
);
// The native tool archives that install-tools.sh accepts, for both platforms.
const installer = readFileSync('scripts/cosponsor/install-tools.sh', 'utf8');
const tools = [...installer.matchAll(/install_binary (https:\S+) \\\n\s+([0-9a-f]{64}) /g)].map(
  ([, url, sha256]) => ({ url, sha256 }),
);
assert.equal(tools.length, 8);
const dependencies = {
  compiler: blueprint.preamble.compiler,
  script: template.hash,
  plutusVersion: blueprint.preamble.plutusVersion,
  aikenPackages: ['aiken-lang-stdlib', 'aiken-lang-fuzz'].map(name => ({
    name,
    version: 'v2.2.0',
    license: 'Apache-2.0',
    sourceTreeSha256: tree(`cosponsor/build/packages/${name}`),
  })),
  locks: manifest([
    'cosponsor/aiken.toml',
    'cosponsor/aiken.lock',
    'cosponsor/plutus.json',
    'cosponsor/LICENSE',
    'src/lib/cosponsor/script.json',
    'package-lock.json',
    'cosponsor/evidence/tip.json',
    'cosponsor/evidence/preprod.json',
  ]),
  libraries: versions,
  tools,
};
const expected = 'cosponsor/evidence/dependencies.json';
if (process.argv.includes('--record-dependencies')) {
  writeFileSync(expected, serialize(dependencies));
  process.exit(0);
}
assert.deepEqual(dependencies, load(expected), 'Pinned source or dependency changed.');
const release = load('cosponsor/artifacts/manifest.json');
assert.equal(release.sha256, sha('cosponsor/artifacts/recover.mjs'));
assert.equal(release.templateHash, template.hash);
const kit = 'cosponsor/artifacts/cosponsor-recovery.zip';
const kitEntries = ['recover.mjs', 'manifest.json', 'RECOVERY.md', 'LICENSE', 'SHA256SUMS'];
if (existsSync(kit)) {
  const members = execFileSync('unzip', ['-Z1', kit], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(members, kitEntries);
  for (const file of members) {
    const actual = execFileSync('unzip', ['-p', kit, file], { maxBuffer: 4000000 });
    assert(
      actual.equals(readFileSync(`cosponsor/artifacts/${file}`)),
      'Stale recovery ZIP. Rebuild with --zip.',
    );
  }
}
const properties = load('cosponsor/artifacts/properties.json');
assert.equal(properties.summary.failed, 0);
assert(properties.summary.passed >= 29);
assert(
  properties.modules.every(m => m.tests.every(t => t.status === 'pass' && t.iterations === 500)),
);
const mutation = load('cosponsor/artifacts/mutation.json');
assert.equal(mutation.original, 'pass');
assert.equal(mutation.mutated, 'fail');
const browser = load('cosponsor/artifacts/browser.json');
assert.equal(browser.templateHash, template.hash);
assert.deepEqual(
  browser.transactions.map(t => t.operation),
  ['pledge', 'pledge', 'submit', 'collect-return', 'claim', 'claim', 'refund', 'refund'],
);
assert.deepEqual(
  browser.transactions.slice(3).map(t => t.stage),
  ['Returned', 'Returned', 'Closed', 'Refunding', 'Closed'],
);
assert.deepEqual(
  browser.transactions.slice(0, 2).map(t => t.walletDouble),
  ['eternl', 'lace'],
);
assert.equal(
  browser.transactions.reduce((sum, t) => sum + BigInt(t.amount ?? '0'), 0n),
  1000000000n,
);
for (const network of ['preprod', 'preview']) {
  const simulation = load(`cosponsor/evidence/${network}-evaluation.json`);
  assert.equal(simulation.endpoint, `https://${network}.koios.rest/api/v1`);
  if (network === 'preview') {
    const [params] = load('cosponsor/evidence/preview.json');
    assert.equal(simulation.magic, 2);
    assert.equal(simulation.network, 'preview');
    assert.equal(simulation.epochLengthSeconds, 86400);
    assert.equal(simulation.lifetimeEpochs, params.gov_action_lifetime);
    assert.equal(simulation.depositLovelace, params.gov_action_deposit);
    assert.equal(simulation.tip.epoch_no, params.epoch_no);
    assert.equal(simulation.tip.block_time, 1666656000 + simulation.tip.abs_slot);
  }
  assert.equal(simulation.templateHash, template.hash);
  assert.deepEqual(
    simulation.results.map(r => r.kind),
    ['create', 'pledge', 'submit', 'collect-return', 'claim', 'refund'],
  );
  for (const r of simulation.results) {
    assert.match(r.unsignedBodyHash, /^[a-f0-9]{64}$/);
    assert.equal(r.measured.length, r.kind === 'collect-return' ? 2 : 1);
    assert(r.measured.every(x => x.mem > 0 && x.steps > 0));
  }
}
const cap = load('cosponsor/evidence/bounds.json');
assert.equal(cap.templateHash, template.hash);
assert.equal(cap.results.length, 20);
assert(
  cap.results.some(r => r.label === 'pledge-100') &&
    cap.results.some(r => r.label === 'claim-30') &&
    cap.results.some(r => r.label === 'refund-30'),
);
const e = load('cosponsor/evidence/local.json');
assert.equal(e.epochLength, 750, 'Release evidence requires the standard local ledger clock.');
checkLedger(e, template.hash, cap.limits.bytes);
const hundred = load('cosponsor/evidence/local-100.json');
assert(hundred.campaigns.every(c => c.templateHash === template.hash));
checkHundred(hundred);
const paths = [
  'AGENTS.md',
  'README.md',
  'cosponsor/AGENTS.md',
  'scripts/cosponsor',
  'src/lib/cosponsor',
  'src/components/cosponsor',
  'src/pages/api/cosponsor',
  'src/pages/cosponsor',
  'cosponsor/lib',
  'cosponsor/validators',
  'cosponsor/ASSESSMENT.md',
  'cosponsor/RECOVERY.md',
  'cosponsor/README.md',
  'tsconfig.json',
  'src/lib/sync/phases/registries.test.ts',
  'cosponsor/aiken.toml',
  'cosponsor/aiken.lock',
  'cosponsor/LICENSE',
  'package.json',
  'package-lock.json',
  'src/components/SubmitGovAction.tsx',
  'src/pages/ga/new.astro',
  'src/pages/t/[slug].astro',
  'src/lib/db/requestDb.ts',
  'src/env.d.ts',
  'src/lib/sync/phases/governance.ts',
  'workers/gov-sync/src/index.ts',
  'migrations/0143_cosponsor.sql',
  'migrations/0144_cosponsor_documents.sql',
  '.github/workflows/cosponsor.yml',
];
const files = git('ls-files', '--cached', '--others', '--exclude-standard', '--', ...paths).split(
  '\n',
);
// Retain the test counts by source without copying a workstation hostname
// or absolute paths from the raw JUnit attributes into source control.
const junit = readFileSync('cosponsor/artifacts/tests.xml', 'utf8');
const suite = junit.match(/<testsuites\b[^>]*\btests="(\d+)"[^>]*\bfailures="0"[^>]*\berrors="0"/);
assert(
  suite && Number(suite[1]) >= 204 && !/<(skipped|failure|error)\b/.test(junit),
  'Run npm run test:cosponsor and resolve failures or skips.',
);
const cases = [...junit.matchAll(/<testcase\b[^>]*classname="([^"]+)"/g)].map(m => m[1]).sort();
assert.equal(cases.length, Number(suite[1]));
assert(cases.every(x => x.startsWith('src/') && files.includes(x)));
assert(cases.includes('src/lib/cosponsor/localLedger.test.ts'));
const report = {
  scope: 'Local rehearsal only. Public Preprod acceptance and mainnet approval outstanding.',
  commit: git('rev-parse', 'HEAD'),
  modifiedSources: !!git('status', '--porcelain', '--', ...paths),
  node: process.version,
  templateHash: template.hash,
  verification: {
    vitest: {
      passed: cases.length,
      byFile: Object.fromEntries(
        [...new Set(cases)].map(name => [name, cases.filter(x => x === name).length]),
      ),
    },
    aiken: {
      seed: properties.seed,
      properties: properties.summary.passed,
      checks: properties.summary.passed * 500,
      mutation,
    },
    browser,
    recovery: {
      sha256: release.sha256,
      bytes: release.bytes,
      dependencies: release.dependencies.map(x => `${x.name}@${x.version}`),
    },
  },
  sourceFiles: manifest(files),
  evidence: manifest([
    expected,
    'cosponsor/evidence/bounds.json',
    'cosponsor/evidence/local.json',
    'cosponsor/evidence/local-100.json',
    'cosponsor/evidence/upstream.json',
    'cosponsor/evidence/preprod-evaluation.json',
    'cosponsor/evidence/preview.json',
    'cosponsor/evidence/preview-evaluation.json',
    'cosponsor/evidence/preview-history.json',
    'cosponsor/artifacts/tests.xml',
    'cosponsor/artifacts/browser.json',
    'cosponsor/artifacts/properties.json',
    'cosponsor/artifacts/mutation.json',
    'cosponsor/artifacts/recover.mjs',
    'cosponsor/artifacts/manifest.json',
    'cosponsor/artifacts/SHA256SUMS',
    ...(existsSync(kit) ? [kit] : []),
  ]),
  campaigns: e.campaigns.map(c => ({ id: c.campaign, ...c.settlement })),
};
writeFileSync('cosponsor/artifacts/rehearsal.json', serialize(report));
if (process.argv.includes('--record-verification'))
  writeFileSync('cosponsor/evidence/verification.json', serialize(report));
console.log(
  report.scope,
  report.commit,
  report.modifiedSources ? 'with working-tree changes' : 'clean sources',
);
