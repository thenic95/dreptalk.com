// Shared helpers for the contract attack tests. Offline script evaluation only.
import { readFileSync } from 'node:fs';
import { CBOR, Redeemer } from '@evolution-sdk/evolution';
import {
  eval_phase_two_raw,
  initSync,
} from '../../../../node_modules/@evolution-sdk/aiken-uplc/dist/web/aiken_uplc.js';
import { hexToBytes as bytes, bytesToHex as hex } from '../../crypto/hex.js';
import {
  addr,
  c,
  cutoffSlot,
  params as p,
  pledge,
  readySlot,
  s,
  slot,
  target,
  wallet,
} from '../__tests__/example.js';
import { asData, build, type Coin, type Context, set, stateOutput } from '../builder.js';
import {
  type Action,
  type Campaign,
  constr,
  creditData,
  datum,
  encode,
  initial,
  keyOf,
  locked,
  preprodMs,
  reference,
  type State,
  tag,
  transition,
} from '../campaign.js';

initSync({
  module: readFileSync('node_modules/@evolution-sdk/aiken-uplc/dist/web/aiken_uplc_bg.wasm'),
});

export type { Action, Campaign, Coin, Context, State };
export {
  addr,
  asData,
  build,
  bytes,
  CBOR,
  c,
  constr,
  creditData,
  cutoffSlot,
  datum,
  encode,
  hex,
  initial,
  keyOf,
  locked,
  p,
  pledge,
  preprodMs,
  readySlot,
  reference,
  s,
  set,
  slot,
  stateOutput,
  tag,
  target,
  transition,
  wallet,
};
export type C = CBOR.CBOR;
export type Body = Map<bigint, C>;
export const REFSTATE = `${'99'.repeat(32)}#1`;
export const ctx = (state?: State, o: Partial<Context> = {}): Context => ({
  params: p,
  registered: !!state,
  slot,
  rewards: 0n,
  current: state ? { ref: REFSTATE, state } : undefined,
  ...o,
});
export type Utxo = [string, C];
export const coinOut = (x: Coin): Utxo => [x.ref, [bytes(x.address), x.amount]];
export function utxos(context: Context, camp: Campaign = c, w = wallet): Utxo[] {
  return [
    coinOut(w.funds),
    coinOut(w.collateral),
    ...(context.current
      ? [[context.current.ref, stateOutput(camp, context.current.state)] as Utxo]
      : []),
  ];
}
export function evaluate(raw: string, u: Utxo[]) {
  return eval_phase_two_raw(
    bytes(raw),
    u.map(x => encode(reference(x[0]))),
    u.map(x => encode(x[1])),
    encode(new Map([[2n, p.cost_models.PlutusV3.map(BigInt)]])),
    BigInt(p.max_tx_ex_steps),
    BigInt(p.max_tx_ex_mem),
    1655769600000n,
    86400n,
    1000,
  ).map(x => Redeemer.fromCBORBytes(x).exUnits);
}
export function verdict(raw: string, u: Utxo[]): string {
  try {
    return `ACCEPTED ${evaluate(raw, u).length}`;
  } catch (e) {
    const m = String(e instanceof Error ? e.message : e).replace(/\s+/g, ' ');
    return /validator crashed|failed script execution|evaluation failure|explicitly (called|errored)|EvaluationFailure|error term/i.test(
      m,
    )
      ? `SCRIPT ${m.slice(0, 90)}`
      : `OTHER ${m.slice(0, 260)}`;
  }
}
export type Parts = { body: Body; redeemers: Map<C, C>; witness: Map<bigint, C> };
export function change(raw: string, fn: (x: Parts) => void) {
  const tx = CBOR.fromCBORHex(raw) as [Body, Map<bigint, C>, boolean, null];
  fn({ body: tx[0], redeemers: tx[1].get(5n) as Map<C, C>, witness: tx[1] });
  return hex(encode(tx));
}
export const outs = (b: Body) => b.get(1n) as C[];
export const setData = (r: Map<C, C>, t: bigint, d: C) => {
  for (const [k, v] of r) if ((k as bigint[])[0] === t) (v as C[])[0] = d;
};
export const fund = (pairs: [number, bigint][]) =>
  pairs.reduce((st, [i, n]) => transition(s, st, pledge(i, n), preprodMs(slot), 0n), initial());
export const two = fund([
  [1, 400000000n],
  [2, target - 400000000n],
]);
export const part = fund([
  [1, 400000000n],
  [2, 200000000n],
]);
export const returned: State = { ...two, stage: 'Returned', integrity: '21'.repeat(32) };
export const submittedState: State = { ...two, stage: 'Submitted', integrity: '21'.repeat(32) };
