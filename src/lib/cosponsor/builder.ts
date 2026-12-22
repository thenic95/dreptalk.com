import { CBOR, Data, Transaction } from '@evolution-sdk/evolution';
import { z } from 'zod';
import { bytesToHex as hex, hexToBytes as bytes } from '../crypto/hex.js';
import {
  ADDRESS,
  CAP,
  check,
  constr,
  creditData,
  datum,
  digest,
  encode,
  fundable,
  initial,
  keyOf,
  locked,
  lovelace,
  preprodMs,
  procedure,
  reference,
  tag,
  transition,
  type Action,
  type Campaign,
  type State,
} from './campaign.js';

type C = CBOR.CBOR;
const positive = z.number().int().positive();
export const paramsSchema = z.object({
  epoch_no: z.number().int().nonnegative(),
  gov_action_deposit: lovelace,
  gov_action_lifetime: positive,
  key_deposit: lovelace,
  min_fee_a: positive,
  min_fee_b: positive,
  max_tx_size: positive,
  coins_per_utxo_size: lovelace,
  price_mem: z.number().positive(),
  price_step: z.number().positive(),
  collateral_percent: positive,
  max_tx_ex_mem: positive,
  max_tx_ex_steps: positive,
  cost_models: z.object({ PlutusV3: z.array(z.number().int()).min(1) }),
});
export type Parameters = z.infer<typeof paramsSchema>;
export interface Coin {
  ref: string;
  address: string;
  amount: bigint;
}
export interface Current {
  ref: string;
  state: State;
}
export interface Context {
  slot: number;
  params: Parameters;
  current?: Current;
  registered: boolean;
  rewards: bigint;
}
export interface WalletInputs {
  funds: Coin;
  collateral: Coin;
  change: string;
}
export interface Budget {
  mem: number;
  steps: number;
}
export const set = (items: C[]) => tag(258, items);
export const assets = (id: string) => new Map([[bytes(id), new Map([[new Uint8Array(), 1n]])]]);
export function stateOutput(c: Campaign, state: State) {
  return new Map<bigint, C>([
    [0n, bytes(`70${c.id}`)],
    [1n, [locked(c.s, state), assets(c.id)]],
    [2n, [1n, tag(24, datum(state))]],
  ]);
}

export function asData(d: Data.Data) {
  return CBOR.fromCBORBytes(Data.toCBORBytes(d));
}
function redeemer(action: Action, ttl: number, collateral: string, loss: bigint, back: bigint) {
  switch (action.kind) {
    case 'create':
      return constr(0);
    case 'pledge':
      return constr(0, creditData(action.credit));
    case 'submit':
      return constr(1, BigInt(ttl), constr(0, ...reference(collateral)), loss, back);
    case 'collect-return':
      return constr(2);
    case 'claim':
    case 'refund':
      return constr(3, action.keys.map(bytes));
  }
}
function compare(a: string, b: string) {
  if (a.slice(0, 64) === b.slice(0, 64)) return Number(a.slice(65)) - Number(b.slice(65));
  return a < b ? -1 : 1;
}

export const minimum = (out: C, p: Parameters) =>
  BigInt(encode(out).length + 160) * BigInt(p.coins_per_utxo_size);
export function minReserve(c: Campaign, p: Parameters) {
  // Price a worst-case state before inviting a pledge. Keep all setup ADA
  // separate from the protocol deposit even when only one claim remains.
  const credits = Array.from({ length: CAP }, () => ({
    address: `00${'ab'.repeat(56)}`,
    amount: BigInt(c.s.target),
  }));
  return minimum(
    stateOutput(c, {
      credits,
      stage: 'Returned',
      integrity: 'ff'.repeat(32),
      excess: 45000000000000000n,
    }),
    p,
  );
}

export function build(
  c: Campaign,
  ctx: Context,
  wallet: WalletInputs,
  action: Action,
  budgets?: Budget[],
) {
  return buildAt(c, ctx, wallet, action, preprodMs(ctx.slot), budgets);
}
export function buildAt(
  c: Campaign,
  ctx: Context,
  wallet: WalletInputs,
  action: Action,
  now: number,
  budgets?: Budget[],
  validitySlots = 300,
) {
  const { s } = c;
  const { current, params: p, slot, rewards } = ctx;
  const { funds, collateral, change } = wallet;
  check(Number.isSafeInteger(slot) && slot >= 0 && rewards >= 0n, 'Invalid chain context.');
  const create = action.kind === 'create',
    submit = action.kind === 'submit',
    collect = action.kind === 'collect-return';
  const funding = create || submit || action.kind === 'pledge';
  check(
    create ? !current && !ctx.registered && s.seed === funds.ref : current && ctx.registered,
    'Registration or campaign state mismatch.',
  );
  check(
    ADDRESS.test(change) &&
      ADDRESS.test(funds.address) &&
      ADDRESS.test(collateral.address) &&
      new Set([funds.ref, collateral.ref, current?.ref]).size === 3,
    'Invalid fee inputs or collateral.',
  );
  check(funds.amount > 0n && collateral.amount > 0n, 'Expected pure ADA fee inputs.');
  if (funding) {
    check(
      // An opening freezes its dates from the epoch it is built in.
      fundable(s, p) && (!create || p.epoch_no === s.epoch),
      'Governance parameters changed. Do not retry funding. Refunds open at cutoff.',
    );
    check(
      BigInt(s.reserve) >= minReserve(c, p) &&
        BigInt(s.minimum) >= minimum([bytes('00'.repeat(57)), BigInt(s.minimum)], p),
      'Campaign reserve or minimum pledge too small.',
    );
  }
  const old = current?.state ?? initial();
  const next = transition(s, old, action, now, rewards);
  const ttl = funding ? Math.min(slot + validitySlots, s.cutoffSlot) : slot + validitySlots;
  const refs = [funds.ref, ...(current ? [current.ref] : [])].sort(compare);
  const purposes = [
    { tag: create ? 'mint' : 'spend', index: create ? 0 : refs.indexOf(current!.ref) },
    ...(collect ? [{ tag: 'reward', index: 0 }] : []),
  ];
  // If minimum ADA rises during a campaign the caller supplies the difference.
  // Reprice after each CBOR width change. All prior reserve stays locked.
  let stateTopUp = 0n;
  for (let pass = 0; !funding && pass < 5; pass++) {
    const gap = minimum(stateOutput(c, next), p) - locked(s, next);
    if (gap <= 0n) break;
    stateTopUp += gap;
    next.excess += gap;
  }
  const payouts = (
    action.kind === 'claim' || action.kind === 'refund'
      ? old.credits.filter(x => action.keys.includes(keyOf(x.address)))
      : []
  ).map(x => {
    let value = x.amount;
    for (let pass = 0; pass < 5; pass++) {
      const required = minimum([bytes(x.address), value], p);
      if (value >= required) break;
      value = required;
    }
    return { ...x, topUp: value - x.amount };
  });
  const topUp = stateTopUp + payouts.reduce((sum, x) => sum + x.topUp, 0n);
  const requiredKeys = [
    ...new Set(
      [
        funds.address,
        collateral.address,
        ...(action.kind === 'pledge' ? [action.credit.address] : []),
      ].map(keyOf),
    ),
  ];
  // The script walks the whole contributor list, and a repayment walks it once
  // per payout while it shrinks. Fitted to cosponsor/evidence/bounds.json with
  // about 10% to spare. Check the exact built transaction against the node as
  // well, including both purposes on a withdrawal.
  const n = Math.max(old.credits.length, next.credits.length);
  const extra = Math.max(0, payouts.length - 1);
  const walked = n - extra / 2;
  const budget =
    budgets ??
    (collect
      ? [
          { mem: 260_000 + n * 15_000, steps: 100_000_000 + n * 5_600_000 },
          { mem: 200_000, steps: 100_000_000 },
        ]
      : [
          {
            mem: 380_000 + n * 30_000 + extra * (60_000 + walked * 3_500),
            steps: 195_000_000 + n * 11_500_000 + extra * (25_000_000 + walked * 1_000_000),
          },
        ]);
  check(
    budget.length === (collect ? 2 : 1) &&
      budget.every(
        b =>
          Number.isSafeInteger(b.mem) && Number.isSafeInteger(b.steps) && b.mem > 0 && b.steps > 0,
      ),
    'Invalid budgets',
  );
  const mem = budget.reduce((a, b) => a + b.mem, 0),
    steps = budget.reduce((a, b) => a + b.steps, 0);
  check(mem <= p.max_tx_ex_mem && steps <= p.max_tx_ex_steps, 'Execution budget exceeded.');
  const execution = BigInt(Math.ceil(p.price_mem * mem + p.price_step * steps));
  const setup = create ? BigInt(s.reserve) + BigInt(p.key_deposit) : 0n;
  const contribution = action.kind === 'pledge' ? action.credit.amount : 0n;
  let fee = BigInt(p.min_fee_b) + execution;
  for (let pass = 0; pass < 8; pass++) {
    const loss = (fee * BigInt(p.collateral_percent) + 99n) / 100n;
    const back = collateral.amount - loss;
    const changeAmount = funds.amount - contribution - setup - fee - topUp;
    check(
      back > 0n && changeAmount > 0n,
      'Insufficient ADA for fees, change or collateral return.',
    );
    const data = redeemer(action, ttl, collateral.ref, loss, back);
    const redeemers = new Map<C, C>();
    const units = (i: number) => [BigInt(budget[i].mem), BigInt(budget[i].steps)];
    redeemers.set(create ? [1n, 0n] : [0n, BigInt(refs.indexOf(current!.ref))], [
      asData(data),
      units(0),
    ]);
    if (collect) redeemers.set([3n, 0n], [asData(constr(0)), units(1)]);
    const views = new Map([[2n, p.cost_models.PlutusV3.map(BigInt)]]);
    // No witness datums. Only the V3 language view is permitted.
    const integrity = digest(Uint8Array.from([...encode(redeemers), ...encode(views)]));
    if (submit) next.integrity = integrity;
    const outputs: C[] = [
      stateOutput(c, next),
      ...payouts.map(x => [bytes(x.address), x.amount + x.topUp]),
      [bytes(change), changeAmount],
    ];
    const returned = [bytes(change), back];
    check(
      back >= minimum(returned, p) && changeAmount >= minimum(outputs.at(-1)!, p),
      'Change or collateral return below minimum ADA.',
    );
    check(
      locked(s, next) >= minimum(outputs[0], p) &&
        payouts.every((x, i) => x.amount + x.topUp >= minimum(outputs[i + 1], p)),
      'State or payout below minimum ADA.',
    );
    const body = new Map<bigint, C>([
      [0n, set(refs.map(reference))],
      [1n, outputs],
      [2n, fee],
      [3n, BigInt(ttl)],
      [11n, bytes(integrity)],
      [13n, set([reference(collateral.ref)])],
      [15n, 0n],
      [16n, returned],
      [17n, loss],
    ]);
    if (!funding) body.set(8n, BigInt(slot));
    if (create) {
      body.set(4n, set([[0n, [1n, bytes(c.id)]]]));
      body.set(9n, assets(c.id));
    }
    if (action.kind === 'pledge') body.set(14n, set([bytes(keyOf(action.credit.address))]));
    if (collect) body.set(5n, new Map([[bytes(`f0${c.id}`), rewards]]));
    if (submit) body.set(20n, set([procedure(s, c.id)]));
    const witness = new Map<bigint, C>([
      [5n, redeemers],
      [7n, set([bytes(c.code)])],
    ]);
    const unsigned = hex(encode([body, witness, true, null]));
    // Include key witnesses, including collateral. The map header stays one byte.
    const signedSize = unsigned.length / 2 + 5 + 101 * requiredKeys.length;
    const needed = BigInt(p.min_fee_a * signedSize + p.min_fee_b) + execution;
    if (needed > fee) {
      fee = needed;
      continue;
    }
    check(
      signedSize <= p.max_tx_size,
      'Transaction exceeds ledger limit. Use an individual claim.',
    );
    Transaction.fromCBORHex(unsigned);
    return {
      unsigned,
      txId: digest(encode(body)),
      body,
      next,
      fee,
      execution,
      ttl,
      setup,
      contribution,
      payouts,
      topUp,
      stateTopUp,
      collateral: loss,
      collateralInput: collateral.amount,
      changeAmount,
      requiredKeys,
      signedSize,
      budget,
      purposes,
    };
  }
  throw Error('Fee calculation did not converge.');
}
export type Preview = ReturnType<typeof build>;

// Prices come from the chain data provider. Today every action costs under
// 1 tADA and needs no top-up. Well above that, assume a wrong price.
export function checkCosts(tx: Preview) {
  check(
    tx.fee <= 3_000_000n && tx.collateral <= 5_000_000n && tx.topUp <= 3_000_000n,
    'Unusually high network charges. Do not sign. Try again later or use the recovery tool.',
  );
}

export function verifyEvaluation(
  tx: Preview,
  items: { tag: string; index: number; mem: number; steps: number }[],
) {
  check(items.length === tx.purposes.length, 'Incomplete evaluation.');
  tx.purposes.forEach(({ tag, index }, i) => {
    const execution = items.find(r => r.tag === tag && r.index === index);
    check(
      execution &&
        Number.isSafeInteger(execution.mem) &&
        Number.isSafeInteger(execution.steps) &&
        execution.mem > 0 &&
        execution.steps > 0 &&
        execution.mem <= tx.budget[i].mem &&
        execution.steps <= tx.budget[i].steps,
      'Script purpose or execution budget mismatch.',
    );
  });
}
