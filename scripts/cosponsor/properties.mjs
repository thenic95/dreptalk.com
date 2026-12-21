import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const result = spawnSync('aiken', ['check', '-D', '--seed', '42001', '--max-success', '500'], {
  cwd: 'cosponsor',
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});
if (result.error) throw result.error;
if (result.status !== 0) {
  console.error(result.stdout);
  throw Error('Aiken tests failed. Run aiken check -D in cosponsor for diagnostics.');
}
const report = JSON.parse(result.stdout);
const properties = report.modules.flatMap(m => m.tests);
assert.equal(report.summary.failed, 0);
assert.equal(report.summary.passed, properties.length);
assert.equal(report.summary.kind.property, properties.length);
assert(
  properties.length >= 25 && properties.every(t => t.status === 'pass' && t.iterations === 500),
);
mkdirSync('cosponsor/artifacts', { recursive: true });
writeFileSync('cosponsor/artifacts/properties.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(
  properties.length,
  'properties passed with',
  properties.length * 500,
  'checks and seed',
  report.seed,
);
