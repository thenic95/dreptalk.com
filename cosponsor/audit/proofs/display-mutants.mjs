// Run from a scratch copy with TESTS=src/components/cosponsor/Preview.dom.test.tsx,
// or from a clean checkout. One exact text replacement per mutant, asserted to match
// once, then the F display tests. The source is restored after every mutant.
// An unmodified control run comes first and must pass.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const S = 'src/components/cosponsor/Shared.tsx';
const C = 'src/components/cosponsor/Campaign.tsx';
const mutants = [
  [S, '<dd>{tADA(tx.fee)}</dd>', '<dd>{tADA(tx.execution)}</dd>'],
  [S, '{tADA(tx.fee + tx.contribution + tx.setup + tx.topUp)}', '{tADA(tx.fee + tx.contribution + tx.setup)}'],
  [S, '{tADA(tx.topUp)} extra', '{tADA(tx.stateTopUp)} extra'],
  [S, 'including {tADA(tx.stateTopUp)} permanently', 'including {tADA(tx.topUp - tx.stateTopUp)} permanently'],
  [S, '<dd>{time(preprodMs(tx.ttl))}</dd>', '<dd>{time(preprodMs(tx.ttl + 1))}</dd>'],
  [S, '{tADA(tx.changeAmount)} to', '{tADA(tx.changeAmount + tx.fee)} to'],
  [S, '<code>{address(session.wallet.change)}</code>', '<code>{address(session.wallet.funds.address)}</code>'],
  [S, '{tADA(tx.collateralInput)} reserved, {tADA(tx.collateral)}', '{tADA(tx.collateralInput)} reserved, {tADA(tx.fee)}'],
  [S, '<code>{address(action.credit.address)}</code>', '<code>{address(session.wallet.change)}</code>'],
  [S, '<dd>{tADA(tx.contribution)}</dd>', '<dd>{tADA(tx.contribution + tx.fee)}</dd>'],
  [S, '{tADA(x.amount)} to <code>{address(x.address)}</code>\n            </dd>', '{tADA(x.amount + 1n)} to <code>{address(x.address)}</code>\n            </dd>'],
  [S, '{tADA(tx.setup - BigInt(c.s.reserve))}', '{tADA(tx.setup)}'],
  [S, '<dd>{tADA(c.s.reserve)} for', '<dd>{tADA(tx.setup)} for'],
  [S, 'Top-up: new total ${tADA(credit.amount)}', 'Top-up: new total ${tADA(tx.contribution)}'],
  [S, 'slot ${tx.next.credits.length} of', 'slot ${tx.next.credits.length + 1} of'],
  [S, 'credit.amount > tx.contribution', 'credit.amount >= tx.contribution'],
  [S, '<dd>{time(c.s.earliestReturnMs)} if', '<dd>{time(c.s.cutoffMs)} if'],
  [S, '{tADA(collected)}\n', '{tADA(c.s.target)}\n'],
  [S, '${tADA(collected - BigInt(c.s.target))} stays', '${tADA(collected)} stays'],
  [S, '<code>{tx.txId}</code>', '<code>{review.c.id}</code>'],
  [S, '.slice(0, 19)', '.slice(0, 16)'],
  [S, 'Math.ceil((c.s.earliestReturnMs', 'Math.floor((c.s.earliestReturnMs'],
  [S, '(receipt ? `-${receipt.txId.slice(0, 12)}` : \'\')', '(receipt ? `-${receipt.address.slice(0, 12)}` : \'\')'],
  [S, '<code>{c.reward}</code>', '<code>{c.address}</code>'],
  [C, '<span>{tADA(credited - funded)} repaid</span>', '<span>{tADA(funded)} repaid</span>'],
  [C, '<span>{tADA(funded)} outstanding</span>', '<span>{tADA(credited)} outstanding</span>'],
  [C, 'fee {tADA(e.fee)}', 'fee {tADA(e.withdrawn)}'],
  [C, "? 'Outstanding' : 'Paid'}", "? 'Paid' : 'Outstanding'}"],
  [C, '<code>{submitted.hash}#0</code>', '<code>{submitted.hash}#1</code>'],
  [C, 'amount: x.amount, txId: e.hash', 'amount: e.fee, txId: e.hash'],
  [C, 'Collected {tADA(e.withdrawn)}', 'Collected {tADA(s.target)}'],
  [C, 'close at <strong>{time(s.cutoffMs)}</strong>', 'close at <strong>{time(s.earliestReturnMs)}</strong>'],
  [C, "? 'Claimed'\n                        : 'Refunded'", "? 'Refunded'\n                        : 'Claimed'"],
  [C, 'value={Number((credited * 10000n) / BigInt(s.target))}', 'value={Number((funded * 10000n) / BigInt(s.target))}'],
];
const run = () =>
  spawnSync('vitest', ['run', process.env.TESTS ?? 'src/components/cosponsor/auditF.dom.test.tsx', '--reporter=json'], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
const failed = r => {
  const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
  return j.testResults
    .flatMap(t => t.assertionResults)
    .filter(a => a.status !== 'passed')
    .map(a => a.title);
};
const control = run();
console.log('control', control.status === 0 ? 'passed' : `FAILED ${failed(control)}`);
if (control.status !== 0) process.exit(1);
let missed = 0;
for (const [i, [file, from, to]] of mutants.entries()) {
  const original = readFileSync(file, 'utf8');
  const n = original.split(from).length - 1;
  if (n !== 1) throw Error(`mutant ${i + 1} matched ${n} times: ${from}`);
  writeFileSync(file, original.replace(from, to));
  try {
    const r = run();
    const f = r.status === 0 ? [] : failed(r);
    if (!f.length) missed++;
    console.log(`M${i + 1}`, f.length ? 'caught by' : 'MISSED', JSON.stringify(f), '|', file.split('/').at(-1), JSON.stringify(from.slice(0, 60)));
  } finally {
    writeFileSync(file, original);
  }
}
console.log(`${mutants.length} mutants, ${mutants.length - missed} caught, ${missed} missed`);
