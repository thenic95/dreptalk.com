// Re-evaluate the exact witness set against the synthetic input UTxOs.
// Derive time from the ledger under test, including the Preprod slot offset.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { encode, reference } from '../../src/lib/cosponsor/campaign.ts';
import { stateOutput, verifyEvaluation } from '../../src/lib/cosponsor/builder.ts';
import { hexToBytes as bytes } from '../../src/lib/crypto/hex.ts';
import { Redeemer } from '@evolution-sdk/evolution';
import {
  eval_phase_two_raw,
  initSync,
} from '../../node_modules/@evolution-sdk/aiken-uplc/dist/web/aiken_uplc.js';

initSync({
  module: readFileSync('node_modules/@evolution-sdk/aiken-uplc/dist/web/aiken_uplc_bg.wasm'),
});

export function localBudget(c, current, p, w, tx) {
  const preview = c.s.network === 'preview' && c.s.magic === 2;
  assert(preview || (c.s.network === 'preprod' && c.s.magic === 1), 'Expected testnet fixture.');
  const refs = [reference(w.funds.ref), reference(w.collateral.ref)];
  const outputs = [w.funds, w.collateral].map(x => [bytes(x.address), x.amount]);
  if (current) {
    refs.push(reference(current.ref));
    outputs.push(stateOutput(c, current.state));
  }
  const evaluated = eval_phase_two_raw(
    bytes(tx.unsigned),
    refs.map(encode),
    outputs.map(encode),
    encode(new Map([[2n, p.cost_models.PlutusV3.map(BigInt)]])),
    BigInt(p.max_tx_ex_steps),
    BigInt(p.max_tx_ex_mem),
    preview ? 1666656000000n : 1655769600000n,
    preview ? 0n : 86400n,
    1000,
  );
  assert.equal(evaluated.length, tx.budget.length);

  const measured = evaluated.map(x => {
    const { tag, index, exUnits: r } = Redeemer.fromCBORBytes(x);
    return { tag, index: Number(index), mem: Number(r.mem), steps: Number(r.steps) };
  });
  verifyEvaluation(tx, measured);
  return measured;
}
