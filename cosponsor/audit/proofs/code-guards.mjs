// Removes one check() call at a time from the website and server code and runs
// the tests. Run from the repository root after CS-001 and CS-006:
//   node cosponsor/audit/proofs/code-guards.mjs [file:line ...]
// Works in temporary copies. WORKERS sets how many run at once (default 2).
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const ROOT = resolve('.');
const LIB = 'src/lib/cosponsor';
const ROUTE = 'src/pages/api/cosponsor/[id].ts';
const only = process.argv.slice(2);
// Nothing can trigger these, or the next line fails anyway. See COVERAGE.md.
const NO_EFFECT = [
  'State or payout below minimum ADA.',
  'Invalid campaign blueprint',
  'Bad script encoding',
  'Sign in to open a campaign.',
  'Unknown payout address.',
  'Evaluation failed.',
];
const jobs = [];
for (const f of [...['wallet', 'client', 'chain', 'builder', 'campaign', 'store'].map(n => `${LIB}/${n}.ts`), ROUTE]) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  for (const m of text.matchAll(/(?<![\w.])check\((?!value: unknown)/g)) {
    // A check() named in a comment is not a check.
    const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
    if (line.includes('//') || /^\s*\*/.test(line)) continue;
    const at = `${basename(f)}:${text.slice(0, m.index).split('\n').length}`;
    const what = text.slice(m.index, m.index + 600);
    const reason = NO_EFFECT.find(r => what.slice(0, what.indexOf(');')).includes(r));
    if (!only.length || only.includes(at))
      jobs.push({
        f,
        at,
        reason,
        text: `${text.slice(0, m.index)}((..._: any[]) => {})(${text.slice(m.index + 6)}`,
        plain: text,
      });
  }
}
const suites = [LIB, 'src/components/cosponsor', 'src/pages/api/cosponsor'];
const test = d =>
  new Promise(done =>
    execFile(
      'node',
      // The recorded evidence and the long contract tests do not read these checks.
      ['node_modules/vitest/vitest.mjs', 'run', ...suites, '--exclude', '**/contract/**', '--testTimeout=90000'],
      { cwd: d, maxBuffer: 1e8, env: { ...process.env, NODE_OPTIONS: '--no-experimental-webstorage' } },
      (e, out) =>
        done({
          failed: !!e,
          by: out.replace(/\x1b\[[0-9;]*m/g, '').match(/^ +× (.*?)(?: \d+ms)?$/m)?.[1] ?? '',
        }),
    ),
  );
const tmp = mkdtempSync(join(tmpdir(), 'cosponsor-checks-'));
const missed = [];
const total = jobs.length;
async function worker(i) {
  const d = join(tmp, String(i));
  cpSync(ROOT, d, {
    recursive: true,
    filter: p => !/\/(node_modules|\.git|dist|\.astro|\.wrangler)$/.test(p),
  });
  symlinkSync(join(ROOT, 'node_modules'), join(d, 'node_modules'));
  if (i === 0) {
    const r = await test(d);
    if (r.failed) throw Error(`The unchanged code fails: ${r.by}`);
    console.log('Unchanged code passes.');
  }
  for (let j; (j = jobs.shift()); ) {
    writeFileSync(join(d, j.f), j.text);
    const r = await test(d);
    writeFileSync(join(d, j.f), j.plain);
    if (!r.failed && !j.reason) missed.push(j.at);
    console.log(j.at, r.failed ? `caught by ${r.by}` : j.reason ? 'no effect, as expected' : 'NOT CAUGHT');
  }
}
try {
  await Promise.all(Array.from({ length: Number(process.env.WORKERS ?? 2) }, (_, i) => worker(i)));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(total, 'checks.', missed.length ? `Not caught: ${missed.join(', ')}` : 'Every one is caught or has no effect.');
process.exitCode = missed.length ? 1 : 0;
