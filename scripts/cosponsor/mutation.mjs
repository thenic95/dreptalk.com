// Require the *same* negative property to distinguish the release source
// from an isolated build with only the payout-address check removed.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'cosponsor-rule-'));
const property = 'payout_redirect_rejected';
function run(expected) {
  const result = spawnSync('aiken', ['check', '-D', '--seed', '42001', '-m', property], {
    cwd: dir,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (!result.stdout.trim().startsWith('{')) throw Error(result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.summary.total, 1);
  assert.equal(report.modules[0].tests[0].title, property);
  assert.equal(report.modules[0].tests[0].status, expected);
  assert.equal(result.status === 0, expected === 'pass');
  console.log(property, expected, '(expected)');
  return report.modules[0].tests[0].status;
}
try {
  for (const name of ['aiken.toml', 'aiken.lock', 'lib', 'validators'])
    cpSync(join('cosponsor', name), join(dir, name), { recursive: true });
  cpSync('cosponsor/build/packages', join(dir, 'build/packages'), { recursive: true });
  const original = run('pass');
  const path = join(dir, 'lib/pool.ak');
  const before = readFileSync(path, 'utf8');
  const condition = 'o.address == payout(c) && ';
  assert.equal(before.split(condition).length, 2);
  writeFileSync(path, before.replace(condition, ''));
  const mutated = run('fail');
  writeFileSync(
    'cosponsor/artifacts/mutation.json',
    `${JSON.stringify({ property, original, mutated, removed: condition }, null, 2)}\n`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
