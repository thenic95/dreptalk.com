// Deterministic upper-bound case for the candidate cap, using base addresses,
// maximum-length frozen anchor, two distinct fee keys and an 8-way batch.
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { localBudget } from './local-budget.mjs';
import {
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
  version: '0.1.0',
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
  reserve: '6000000',
  minimum: '2000000',
};
const c = campaign(s);
const addr = i => `00${i.toString(16).padStart(2, '0').repeat(28)}${'88'.repeat(28)}`;
const wallet = {
  funds: { ref: s.seed, address: addr(1), amount: 10000000000n },
  collateral: { ref: `${'ef'.repeat(32)}#65535`, address: addr(9), amount: 5000000000n },
  change: addr(1),
};
const results = [];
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
for (let i = 1; i <= 8; i++) {
  state = measure(`pledge-${i}`, state, {
    kind: 'pledge',
    credit: { address: addr(i), amount: BigInt(s.target) / 8n },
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
for (const count of [1, 2, 4, 8]) {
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
