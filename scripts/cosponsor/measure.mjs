// Deterministic upper-bound case for the candidate cap, using base addresses,
// maximum-length frozen anchor, two distinct fee keys and a 30-way batch.
// Networks change their memory limit. Preprod went from 17.5 to 16.5 million in
// epoch 333, where 40 repayments no longer fit. Thirty still fit at 14 million.
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { localBudget } from './local-budget.mjs';
import {
  CAP,
  RESERVE,
  minimumPledge,
  campaign,
  epochStart,
  preprodMs,
  keyOf,
  initial,
} from '../../src/lib/cosponsor/campaign.ts';
import { build, paramsSchema, minReserve } from '../../src/lib/cosponsor/builder.ts';
const p = paramsSchema.parse(
  JSON.parse(readFileSync('cosponsor/evidence/preprod.json', 'utf8'))[0],
);
const slot = epochStart(p.epoch_no) + 1000;
const cutoffSlot = slot + 600;
const s = {
  version: '0.2.0',
  network: 'preprod',
  magic: 1,
  action: 'InfoAction',
  draft: 'cap-test',
  seed: `${'12'.repeat(32)}#65535`,
  anchorUrl: `ipfs://${'a'.repeat(121)}`,
  anchorHash: 'aa'.repeat(32),
  epoch: p.epoch_no,
  lifetime: p.gov_action_lifetime,
  cutoffSlot,
  cutoffMs: preprodMs(cutoffSlot),
  earliestReturnMs: preprodMs(epochStart(p.epoch_no + p.gov_action_lifetime + 2)),
  target: p.gov_action_deposit,
  reserve: String(RESERVE),
  minimum: String(minimumPledge(p.gov_action_deposit)),
};
const c = campaign(s);
const addr = i => `00${i.toString(16).padStart(4, '0').repeat(14)}${'88'.repeat(28)}`;
const wallet = {
  funds: { ref: s.seed, address: addr(501), amount: 10000000000n },
  collateral: { ref: `${'ef'.repeat(32)}#65535`, address: addr(509), amount: 5000000000n },
  change: addr(501),
};
const results = [];
// Every step is built and run. Only the labelled ones are recorded.
function measure(label, state, action, at = slot, rewards = 0n) {
  const current = state ? { ref: `${'99'.repeat(32)}#65535`, state } : undefined;
  const w =
    action.kind === 'pledge'
      ? { ...wallet, funds: { ...wallet.funds, address: action.credit.address } }
      : wallet;
  const tx = build(c, { params: p, current, slot: at, rewards, registered: !!current }, w, action);
  const measured = localBudget(c, current, p, w, tx).map(({ tag, mem, steps }) => ({
    tag,
    mem,
    steps,
  }));
  if (!label) return tx.next;
  const result = { label, fee: Number(tx.fee), signedSizeUpperBound: tx.signedSize, measured };
  results.push(result);
  console.log(
    label,
    tx.fee.toString(),
    tx.signedSize,
    measured.map(r => `${r.mem}/${r.steps}`).join(' '),
  );
  return tx.next;
}
measure('create', undefined, { kind: 'create' });
let state = initial();
// Each contributor makes the smallest pledge. The last one completes the target.
const recorded = [1, 2, 8, 25, 50, 75, CAP];
for (let i = 1; i <= CAP; i++) {
  state = measure(recorded.includes(i) && `pledge-${i}`, state, {
    kind: 'pledge',
    credit: { address: addr(i), amount: BigInt(s.minimum) },
  });
}
const submitted = measure('submit', state, { kind: 'submit' });
const returned = measure(
  'collect-return',
  submitted,
  { kind: 'collect-return' },
  epochStart(s.epoch + s.lifetime + 2),
  BigInt(s.target),
);
// The budget is a formula. Check it between the recorded sizes as well.
for (const n of [1, 2, 5, 10, 30, 40, 60, 80, 99])
  for (const count of [1, 2, 10, 20, 30].filter(k => k <= n)) {
    const some = { ...returned, credits: returned.credits.slice(0, n) };
    const keys = some.credits.slice(-count).map(x => keyOf(x.address));
    measure(null, some, { kind: 'claim', keys }, epochStart(s.epoch + s.lifetime + 2));
    measure(
      null,
      { ...some, stage: 'Funding', integrity: '' },
      { kind: 'refund', keys: keys.toReversed() },
      cutoffSlot,
    );
  }
for (const count of [1, 2, 8, 20, 30]) {
  const keys = state.credits
    .slice(-count)
    .reverse()
    .map(x => keyOf(x.address));
  measure(
    `claim-${count}`,
    returned,
    { kind: 'claim', keys },
    epochStart(s.epoch + s.lifetime + 2) + 5,
  );
  measure(`refund-${count}`, state, { kind: 'refund', keys }, cutoffSlot);
}
const evidence = `${JSON.stringify(
  {
    network: 'offline Preprod parameters',
    epoch: p.epoch_no,
    templateHash: c.templateHash,
    instance: c.id,
    limits: { bytes: p.max_tx_size, mem: p.max_tx_ex_mem, steps: p.max_tx_ex_steps },
    minReserve: Number(minReserve(c, p)),
    results,
  },
  null,
  2,
)}\n`;
const path = 'cosponsor/evidence/bounds.json';
if (process.argv.includes('--record')) writeFileSync(path, evidence);
else assert.equal(readFileSync(path, 'utf8'), evidence, 'Measured cap evidence changed.');
