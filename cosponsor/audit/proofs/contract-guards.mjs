// Removes one contract rule at a time and runs the tests against the result.
// Run from the repository root, with the pinned tools on PATH, after CS-001:
//   node cosponsor/audit/proofs/contract-guards.mjs [number ...]
// Works in temporary copies. Without numbers it runs all 105 changes, which
// takes 10 to 30 minutes. WORKERS sets how many run at once (default 3).
import { execFile } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// These have no effect. COVERAGE.md gives the reason for each.
const NO_EFFECT = [11, 38, 41, 60, 61, 68, 78, 94, 95, 98, 99, 100, 101, 102];
// The even-share rule from CS-002 already covers these limits on the last slot.
if (readFileSync('cosponsor/lib/pool.ak', 'utf8').includes('c.amount * ( 8 - count )'))
  NO_EFFECT.push(73, 76, 77);
// [file, line of the first changed text, old, new]
const V = 'validators/campaign.ak', P = 'lib/pool.ak', Y = 'lib/body.ak';
const LIST = [
[V,20,'expect [o] =','expect [o, ..] ='],[V,21,'expect o.address == address.from_script(id)',''],[V,22,'expect o.reference_script == None',''],
[V,25,`expect
    o.value == assets.merge(
      assets.from_asset(id, #"", 1),
      assets.from_lovelace(pool.locked(state, cfg.reserve)),
    )`,''],
[V,36,'n < t || n == t && !upper.is_inclusive','n <= t'],[V,36,'n < t || n == t && !upper.is_inclusive','n < t'],[V,36,'n < t || n == t && !upper.is_inclusive','True'],
[V,41,'n >= t','n > t'],[V,41,'n >= t','True'],[V,41,'n >= t','n >= t - 1000'],
[V,45,'expect [input] =','expect [input, ..] ='],[V,56,'expect input.output_reference == ref',''],[V,57,'expect assets.quantity_of(input.output.value, id, #"") == 1',''],
[V,63,'expect tx.mint == assets.from_asset(id, #"", 1)',''],[V,64,'tx.proposal_procedures == [] && tx.withdrawals == []','tx.withdrawals == []'],[V,64,'tx.proposal_procedures == [] && tx.withdrawals == []','tx.proposal_procedures == []'],
[V,65,'expect list.any(tx.inputs, fn(i) { i.output_reference == cfg.seed })',''],[V,66,'expect [RegisterCredential { credential, .. }] =','expect [RegisterCredential { credential, .. }, ..] ='],[V,67,'expect credential == Script(id)',''],
[V,68,'cfg.target >= cfg.minimum && cfg.minimum > 0 && cfg.reserve > 0','cfg.minimum > 0 && cfg.reserve > 0'],[V,68,'cfg.minimum > 0 && cfg.reserve > 0','cfg.reserve > 0'],[V,68,'cfg.minimum > 0 && cfg.reserve > 0','cfg.minimum > 0'],
[V,69,'expect cfg.earliest_return > cfg.cutoff',''],[V,69,'cfg.earliest_return > cfg.cutoff','cfg.earliest_return >= cfg.cutoff'],
[V,70,'length(cfg.commitment) == 32 && length(cfg.anchor_hash) == 32','length(cfg.anchor_hash) == 32'],[V,70,'length(cfg.commitment) == 32 && length(cfg.anchor_hash) == 32','length(cfg.commitment) == 32'],
[V,71,'length(cfg.url) >= 24 && length(cfg.url) <= 128','length(cfg.url) <= 128'],[V,71,'length(cfg.url) >= 24 && length(cfg.url) <= 128','length(cfg.url) >= 24'],[V,72,'expect before(tx, cfg.cutoff)',''],
[V,73,'output_state(tx, id, cfg) == pool.initial','output_state(tx, id, cfg).stage == Funding'],
[V,85,'assets.is_zero(tx.mint) && tx.certificates == []','tx.certificates == []'],[V,85,'assets.is_zero(tx.mint) && tx.certificates == []','assets.is_zero(tx.mint)'],[V,86,'expect action == Collect || tx.withdrawals == []',''],[V,87,'expect tx.proposal_procedures == [] || old.stage == Funding',''],
[V,90,'tx.proposal_procedures == [] && before(tx, cfg.cutoff)','before(tx, cfg.cutoff)'],[V,90,'tx.proposal_procedures == [] && before(tx, cfg.cutoff)','tx.proposal_procedures == []'],[V,91,'next == pool.pledge(old, c, cfg, tx.extra_signatories)','pool.pledge(old, c, cfg, tx.extra_signatories).stage == next.stage'],
[V,94,'expect before(tx, cfg.cutoff)',''],[V,95,'old.stage == Funding && pool.total(old.credits) == cfg.target','pool.total(old.credits) == cfg.target'],[V,95,'old.stage == Funding && pool.total(old.credits) == cfg.target','old.stage == Funding'],
[V,96,`expect
          next == State { ..old, stage: Submitted, integrity: next.integrity }`,''],
[V,98,`expect
          tx.proposal_procedures == [
            ProposalProcedure {
              deposit: cfg.target,
              return_address: Script(id),
              governance_action: NicePoll,
            },
          ]`,''],
[V,106,'body.matches(tx, id, cfg, next, ttl, collateral, loss, back)','True'],
[V,109,'old.stage == Submitted && from(tx, cfg.earliest_return)','from(tx, cfg.earliest_return)'],[V,109,'old.stage == Submitted && from(tx, cfg.earliest_return)','old.stage == Submitted'],[V,110,'expect [Pair(account, balance)] =','expect [Pair(account, balance), ..] ='],
[V,111,'account == Script(id) && balance >= cfg.target','balance >= cfg.target'],[V,111,'account == Script(id) && balance >= cfg.target','account == Script(id)'],[V,112,'expect next.excess >= balance - cfg.target',''],[V,113,'next == State { ..old, stage: Returned, excess: next.excess }','next.stage == Returned'],
[V,116,'expect tx.proposal_procedures == []',''],[V,117,'expect old.stage == Returned || from(tx, cfg.cutoff)',''],[V,117,'old.stage == Returned || from(tx, cfg.cutoff)','from(tx, cfg.cutoff)'],[V,118,'expect next.excess >= old.excess',''],[V,120,'expect head.address == address.from_script(id)',''],
[V,124,'expect list.length(outputs) == count + 1',''],[V,124,'list.length(outputs) == count + 1','list.length(outputs) >= count + 1'],[V,124,'list.length(outputs) == count + 1','list.length(outputs) >= count'],
[V,125,'next == pool.pay(','next.stage != Funding && next != pool.pay('],
[V,138,`list.any(
      tx.inputs,
      fn(i) {
        i.output.address == address.from_script(id) && assets.quantity_of(
          i.output.value,
          id,
          #"",
        ) == 1
      },
    )`,'True'],
[V,141,'i.output.address == address.from_script(id) && assets.quantity_of(','assets.quantity_of('],[V,141,`i.output.address == address.from_script(id) && assets.quantity_of(
          i.output.value,
          id,
          #"",
        ) == 1`,'i.output.address == address.from_script(id)'],
[V,151,'    fail\n','    True\n'],
[P,55,'reserve + state.excess + if','reserve + if'],[P,55,'if state.stage == Submitted {','if state.stage == Submitted || state.stage == Returned {'],
[P,78,'expect x.stake == c.stake',''],[P,79,'amount: x.amount + c.amount','amount: c.amount'],[P,92,'expect before.stage == Funding',''],[P,93,'expect bytearray.length(c.key) == 28',''],[P,94,'expect c.stake == #"" || bytearray.length(c.stake) == 28',''],[P,95,'expect list.has(signers, c.key)',''],
[P,96,'expect c.amount >= config.minimum',''],[P,96,'c.amount >= config.minimum','c.amount >= 0'],[P,100,'expect count <= 8',''],[P,101,'expect remaining == 0 || count < 8 && remaining >= config.minimum',''],[P,101,'remaining == 0 || count < 8 && remaining >= config.minimum','remaining == 0 || count < 8'],[P,101,'remaining == 0 || count < 8 && remaining >= config.minimum','remaining == 0 || remaining >= config.minimum'],[P,101,'remaining == 0 || count < 8','remaining == 0 || count <= 8'],
[P,109,'[] -> outputs == []','[] -> True'],[P,114,'o.address == payout(c) && coin >= c.amount','coin >= c.amount'],[P,114,'o.address == payout(c) &&','o.address.payment_credential == payout(c).payment_credential &&'],[P,114,'coin >= c.amount &&','True &&'],[P,114,'coin >= c.amount','coin + 1 >= c.amount'],
[P,114,`o.value == assets.from_lovelace(
        coin,
      )`,'True'],[P,116,'o.datum == NoDatum','True'],[P,116,'o.reference_script == None','True'],[P,116,`paid_in_full(
        cs,
        os,
      )`,'True'],
[P,125,`expect
    state.stage == Returned || state.stage == Funding || state.stage == Refunding`,''],[P,127,'expect keys != []',''],[P,132,'expect list.length(keys) == list.length(paid)',''],[P,133,'expect paid_in_full(paid, outputs)',''],[P,135,'if rest == [] {','if state.stage != Returned {'],[P,137,'else if state.stage == Returned {','else if state.stage != Returned {'],
[Y,14,'length(r.transaction_id) == 32 && r.output_index >= 0','r.output_index >= 0'],[Y,14,'length(r.transaction_id) == 32 && r.output_index >= 0','length(r.transaction_id) == 32'],[Y,30,'expect n >= 24',''],[Y,31,'if n < 256 {','if n <= 256 {'],[Y,31,'if n < 256 {','if n < 255 {'],
[Y,48,'expect [a, b] = tx.inputs','expect [a, b, ..] = tx.inputs'],[Y,49,'expect [_, change] = tx.outputs','expect [_, change, ..] = tx.outputs'],
[Y,50,'ttl > 0 && ',''],[Y,50,'loss > 0 && ',''],[Y,50,'back > 0 && ',''],[Y,50,' && length(next.integrity) == 32',''],[Y,97,'blake2b_256(body) == tx.id','blake2b_256(body) != #""'],
];

const ROOT = resolve('.');
const only = process.argv.slice(2).map(Number);
const src = f => readFileSync(join(ROOT, 'cosponsor', f), 'utf8');
const strip = t => t.replace(/\x1b\[[0-9;]*m/g, '');
const jobs = LIST.map(([file, line, old, neu], id) => {
  // Take the match nearest to the recorded line. CS-002 moves some by four.
  const t = src(file);
  const found = [];
  for (let k = t.indexOf(old); k >= 0; k = t.indexOf(old, k + 1)) {
    const first = t.slice(0, k).split('\n').length;
    const last = first + old.split('\n').length - 1;
    found.push({ k, far: line < first ? first - line : line > last ? line - last : 0 });
  }
  found.sort((a, b) => a.far - b.far);
  if (!found.length || found[0].far > 6 || found[1]?.far === found[0].far)
    throw Error(`Change ${id}: cannot place ${JSON.stringify(old.slice(0, 60))} near line ${line}.`);
  const { k } = found[0];
  return { id, file, line, old, text: t.slice(0, k) + neu + t.slice(k + old.length) };
}).filter(j => !only.length || only.includes(j.id));
if (process.env.DRY) {
  console.log(jobs.length, 'changes can be placed.');
  process.exit();
}
const sh = (cmd, args, cwd) =>
  new Promise(done =>
    execFile(cmd, args, { cwd, maxBuffer: 1e8 }, (e, out, err) =>
      done({ code: e ? (e.code ?? 1) : 0, out: strip(out + err) }),
    ),
  );
const tmp = mkdtempSync(join(tmpdir(), 'cosponsor-guards-'));
const files = ['validators/campaign.ak', 'lib/pool.ak', 'lib/body.ak'];
async function check(d, job) {
  for (const f of files) writeFileSync(join(d, 'cosponsor', f), job?.file === f ? job.text : src(f));
  // Without -D, so that a variable left unused does not count as a failure.
  const aiken = await sh('aiken', ['check', '--seed', '42001', '--max-success', '200'], join(d, 'cosponsor'));
  const built = await sh('aiken', ['build'], join(d, 'cosponsor'));
  if (built.code) return 'does not compile';
  await sh('node', ['scripts/cosponsor/blueprint.mjs'], d);
  const t = await sh('node', ['node_modules/vitest/vitest.mjs', 'run', '--config', 'guards.config.mjs'], d);
  return [aiken.code && 'Aiken tests', t.code && 'script tests'].filter(Boolean).join(' and ');
}
async function worker(i) {
  const d = join(tmp, String(i));
  mkdirSync(d);
  for (const p of ['cosponsor', 'scripts', 'src/lib', 'config', 'package.json', 'tsconfig.json'])
    cpSync(join(ROOT, p), join(d, p), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(d, 'node_modules'));
  writeFileSync(
    join(d, 'guards.config.mjs'),
    `export default { cacheDir: '${d}/.vite', resolve: { alias: { '@': '${d}/src' } }, test: { environment: 'node', testTimeout: 600000, include: ['src/lib/cosponsor/campaign.test.ts', 'src/lib/cosponsor/contract/attacks.test.ts'] } };`,
  );
  if (i === 0) {
    const failed = await check(d);
    if (failed) throw Error(`The unchanged contract fails: ${failed}`);
    console.log('Unchanged contract passes.');
  }
  for (let j; (j = jobs.shift()); ) {
    const by = await check(d, j);
    const ok = by || NO_EFFECT.includes(j.id);
    if (!ok) missed.push(j.id);
    console.log(j.id, `${j.file}:${j.line}`, by ? `caught by ${by}` : ok ? 'no effect, as expected' : 'NOT CAUGHT');
  }
}
const missed = [];
try {
  await Promise.all(Array.from({ length: Number(process.env.WORKERS ?? 3) }, (_, i) => worker(i)));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(missed.length ? `Not caught: ${missed.join(', ')}` : 'Every change was caught or has no effect.');
process.exitCode = missed.length ? 1 : 0;
