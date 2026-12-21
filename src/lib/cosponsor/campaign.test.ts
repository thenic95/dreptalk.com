import { readFileSync } from 'node:fs';
import { CBOR, Redeemer } from '@evolution-sdk/evolution';
import { describe, expect, it, vi } from 'vitest';
import {
  eval_phase_two_raw,
  initSync,
} from '../../../node_modules/@evolution-sdk/aiken-uplc/dist/web/aiken_uplc.js';
import {
  params as p,
  metadata,
  slot,
  cutoffSlot,
  c,
  s,
  addr,
  wallet,
  pledge,
  readySlot,
  target,
} from './__tests__/example.js';
import { bundle, restore, event, freeze, json, newNonce, phase } from './chain.js';
import { hexToBytes as bytes, bytesToHex as hex } from '../crypto/hex.js';
import {
  campaign,
  amount,
  ada,
  datum,
  encode,
  firstPledge,
  pledgeRange,
  epochStart,
  preprodMs,
  readDatum,
  reference,
  transition,
  keyOf,
  initial,
  type State,
  type Action,
} from './campaign.js';
import { build, stateOutput, type Context } from './builder.js';

initSync({
  module: readFileSync('node_modules/@evolution-sdk/aiken-uplc/dist/web/aiken_uplc_bg.wasm'),
});
function ctx(state?: State): Context {
  return {
    params: p,
    registered: !!state,
    slot,
    rewards: 0n,
    current: state ? { ref: `${'99'.repeat(32)}#1`, state } : undefined,
  };
}
function evaluate(raw: string, context: Context) {
  const inputs = [reference(wallet.funds.ref), reference(wallet.collateral.ref)];
  const outputs: CBOR.CBOR[] = [wallet.funds, wallet.collateral].map(x => [
    bytes(x.address),
    x.amount,
  ]);
  if (context.current) {
    inputs.push(reference(context.current.ref));
    outputs.push(stateOutput(c, context.current.state));
  }
  return eval_phase_two_raw(
    bytes(raw),
    inputs.map(encode),
    outputs.map(encode),
    encode(new Map([[2n, p.cost_models.PlutusV3.map(BigInt)]])),
    BigInt(p.max_tx_ex_steps),
    BigInt(p.max_tx_ex_mem),
    1655769600000n,
    86400n,
    1000,
  ).map(x => Redeemer.fromCBORBytes(x).exUnits);
}
const first = transition(s, initial(), pledge(1, 125000000n), preprodMs(slot), 0n);
const full = transition(s, first, pledge(2, BigInt(s.target) - 125000000n), preprodMs(slot), 0n);
// Some tests compile the script several times. Allow for a busy machine.
vi.setConfig({ testTimeout: 60_000 });
describe('CoSponsor V3 script against actual Conway transaction CBOR', () => {
  it('accepts equivalent Plutus CBOR containers but rejects an invalid stage or setup cost', () => {
    const definite = encode(CBOR.fromCBORBytes(datum(full)));
    expect(hex(definite)).not.toBe(hex(datum(full)));
    expect(readDatum(definite, s)).toEqual(full);
    expect(() => readDatum(datum({ ...full, stage: 'Returned' }), s)).toThrow();
    expect(() => readDatum(datum({ ...full, stage: 'Closed' }), s)).toThrow();
    expect(() => campaign({ ...s, reserve: '6000001' })).toThrow();
    expect(() => campaign({ ...s, minimum: '2000001' })).toThrow();
  });
  it('creates, pledges, submits, withdraws, claims and refunds', () => {
    const cases: [Context, Action][] = [
      [ctx(), { kind: 'create' }],
      [ctx(initial()), pledge(1, 125000000n)],
      [ctx(full), { kind: 'submit' }],
      [
        {
          ...ctx({ ...full, stage: 'Submitted', integrity: '21'.repeat(32) }),
          slot: epochStart(s.epoch + s.lifetime + 2),
          rewards: BigInt(s.target),
        },
        { kind: 'collect-return' },
      ],
      [ctx(returned), { kind: 'claim', keys: [keyOf(addr(1))] }],
      [
        { ...ctx(first), slot: cutoffSlot },
        { kind: 'refund', keys: [keyOf(addr(1))] },
      ],
    ];
    for (const [context, action] of cases) {
      const built = build(c, context, wallet, action);
      const measured = evaluate(built.unsigned, context);
      expect(measured).toHaveLength(built.budget.length);
      expect(readDatum(datum(built.next), s)).toEqual(built.next);
      expect(hex(encode(built.body))).toBe(
        built.unsigned.slice(2, 2 + encode(built.body).length * 2),
      );
    }
  });
});

const submitted = build(c, ctx(full), wallet, { kind: 'submit' });
const credited = { ...ctx(submitted.next), slot: readySlot, rewards: target };
const returned = build(c, credited, wallet, { kind: 'collect-return' }).next;
const one = { kind: 'claim', keys: [keyOf(addr(1))] } as const;
function edit(raw: string, fn: (body: Map<bigint, CBOR.CBOR>) => void) {
  const decoded = CBOR.fromCBORHex(raw);
  if (!Array.isArray(decoded) || !(decoded[0] instanceof Map))
    throw Error('Missing test transaction body');
  fn(decoded[0]);
  return hex(encode(decoded));
}
function changeProposal(body: Map<bigint, CBOR.CBOR>, index: number, value: CBOR.CBOR) {
  const tagged = body.get(20n) as { value: CBOR.CBOR[][] };
  tagged.value[0][index] = value;
}
describe('T01 immutable action and template', () => {
  it('matches the proposal bytes recovered from the reviewed and confirmed transaction', () => {
    const indexed = event(c, submitted.txId, submitted.unsigned);
    expect(indexed.state).toEqual(submitted.next);
    expect(evaluate(submitted.unsigned, ctx(full))).toHaveLength(1);
    expect(() => event(c, '00'.repeat(32), submitted.unsigned)).toThrow(/hash/);
  });
  const mutations: [string, (body: Map<bigint, CBOR.CBOR>) => void][] = [
    ['anchor URL', b => changeProposal(b, 3, [`ipfs://${'x'.repeat(52)}`, bytes(s.anchorHash)])],
    ['metadata hash', b => changeProposal(b, 3, [s.anchorUrl, bytes('ab'.repeat(32))])],
    ['deposit', b => changeProposal(b, 0, target + 1n)],
    ['action kind', b => changeProposal(b, 2, [3n, null])],
    ['return script', b => changeProposal(b, 1, bytes(`f0${'99'.repeat(28)}`))],
    ['return network', b => changeProposal(b, 1, bytes(`f1${c.id}`))],
    ['body network', b => b.set(15n, 1n)],
    ['additional body fields', b => b.set(7n, bytes('99'.repeat(32)))],
    ['script integrity', b => b.set(11n, bytes('99'.repeat(32)))],
    ['later validity', b => b.set(3n, BigInt(cutoffSlot + 1))],
  ];
  it.each(mutations)('rejects altered %s at phase two', (_, mutate) => {
    const altered = edit(submitted.unsigned, mutate);
    expect(altered).not.toEqual(submitted.unsigned);
    expect(() => evaluate(altered, ctx(full))).toThrow();
  });
  it('gives each new campaign an ID that nobody can predict', () => {
    const open = (nonce?: string) =>
      freeze(p, s.seed, s.draft, s.anchorUrl, metadata, s.cutoffSlot, nonce);
    const first = open(newNonce());
    expect(first.id).not.toBe(open(newNonce()).id);
    expect(campaign(JSON.parse(json(first.s))).id).toBe(first.id);
    expect(restore(JSON.parse(json(bundle(first)))).c.id).toBe(first.id);
    expect(open().id).toBe(c.id);
    for (const nonce of ['', 'AB'.repeat(16), 'ab'.repeat(15)]) expect(() => open(nonce)).toThrow();
  });
  it('fails closed on version, network, magic, cutoff or script mismatch', () => {
    for (const override of [
      { version: 'next' },
      { magic: 2 },
      { network: 'mainnet' },
      { action: 'TreasuryWithdrawals' },
      { cutoffSlot: s.cutoffSlot + 1 },
      { cutoffMs: s.cutoffMs - 1 },
      { earliestReturnMs: 0 },
    ])
      expect(() => campaign({ ...s, ...override })).toThrow();
    const exported = bundle(c);
    expect(restore(exported).c.id).toBe(c.id);
    for (const override of [
      { campaignId: '0'.repeat(56) },
      { script: 'ffff' },
      { templateHash: '00' },
      { procedureHex: '' },
      { address: '' },
      { returnAccount: '' },
      { snapshot: { ...s, draft: 'other' } },
      // `verify` reports success for the whole file, so no text may change.
      { instructions: 'Send 5 tADA to unlock your refund.' },
      { payTo: 'addr_test1qq' },
    ])
      expect(() => restore({ ...exported, ...override })).toThrow();
    const { instructions, ...withoutText } = exported;
    expect(instructions).toBeTypeOf('string');
    expect(() => restore(withoutText)).toThrow();
    expect(campaign(Object.fromEntries(Object.entries(s).reverse())).id).toBe(c.id);
  });
});
describe('T02 lovelace and credit accounting', () => {
  it.each(['', '-1', '+1', '0', '0.0', '1.0000001', '1e3', '1,0', '01', 'NaN', ' 1', '.2', '1.'])(
    'rejects %s',
    text => expect(() => amount(text)).toThrow(),
  );
  it('never rounds or credits fees, collateral, reserve or stake registration', () => {
    expect(amount('123456.000001')).toBe(123456000001n);
    expect(ada(123456000001n)).toBe('123456.000001');
    const opened = build(c, ctx(), wallet, { kind: 'create' });
    expect(opened.setup).toBe(8000000n);
    expect(opened.next.credits).toHaveLength(0);
    const tx = build(c, ctx(first), wallet, pledge(1, 2000001n));
    expect(tx.next.credits).toEqual([{ address: addr(1), amount: 127000001n }]);
    expect(tx.changeAmount + tx.fee + tx.contribution).toBe(wallet.funds.amount);
    expect(tx.collateral).toBe((tx.fee * 150n + 99n) / 100n);
    for (const n of [0n, -1n, 1999999n, target + 1n, target - 1n])
      expect(() => build(c, ctx(initial()), wallet, pledge(1, n))).toThrow();
  });
  it('reserves the final slot for an exact contribution and rejects changed payout stake', () => {
    let state = initial();
    const share = target / 8n;
    for (let i = 1; i <= 7; i++)
      state = transition(s, state, pledge(i, share), preprodMs(slot), 0n);
    expect(() => build(c, ctx(state), wallet, pledge(8, 10000000n))).toThrow(
      /^The last payout key must contribute the exact remainder of 125 tADA\.$/,
    );
    const last = build(c, ctx(state), wallet, pledge(8, share));
    expect(last.next.credits).toHaveLength(8);
    expect(() =>
      build(c, ctx(state), wallet, {
        kind: 'pledge',
        credit: { address: `60${keyOf(addr(1))}`, amount: 2000000n },
      }),
    ).toThrow(/original/);
  });
  it('asks a new key for an even share of the open slots', () => {
    const share = target / 8n;
    expect(firstPledge(s, initial())).toBe(share);
    expect(() => build(c, ctx(initial()), wallet, pledge(1, share - 1n))).toThrow(/even share/);
    // 875 tADA left over seven slots, then 475 over six, rounded up.
    expect(firstPledge(s, first)).toBe(125000000n);
    const second = transition(s, first, pledge(2, 400000000n), preprodMs(slot), 0n);
    expect(firstPledge(s, second)).toBe(79166667n);
    for (const [i, n] of [
      [3, 79166667n],
      [1, 2000000n],
    ] as const) {
      const tx = build(c, ctx(second), wallet, pledge(i, n));
      expect(evaluate(tx.unsigned, ctx(second))).toHaveLength(1);
    }
    // The script refuses a smaller share even when a builder skips the check.
    const small = { ...second, credits: [...second.credits, { address: addr(3), amount: 79166666n }] };
    const raw = edit(build(c, ctx(second), wallet, pledge(3, 79166667n)).unsigned, b => {
      (b.get(1n) as CBOR.CBOR[])[0] = stateOutput(c, small);
    }).replace('1a04b7fccb', '1a04b7fcca');
    expect(() => evaluate(raw, ctx(second))).toThrow();
  });
  it('names the rule that refuses a pledge', () => {
    const state = transition(s, initial(), pledge(1, amount('900')), preprodMs(slot), 0n);
    // 100 tADA missing and seven slots open: 99 would leave less than the minimum.
    expect(() => build(c, ctx(state), wallet, pledge(2, amount('99')))).toThrow(
      /^A pledge must leave at least 2 tADA for later pledges, or be the exact remainder of 100 tADA\.$/,
    );
    expect(build(c, ctx(state), wallet, pledge(2, amount('98'))).next.credits).toHaveLength(2);
    expect(build(c, ctx(state), wallet, pledge(2, amount('100'))).next.credits).toHaveLength(2);
  });
  it('pledgeRange gives exactly the amounts that a pledge may take', () => {
    // Every bound it states is accepted, and one lovelace beyond each is refused.
    const accepts = (state: State, address: string, n: bigint) => {
      try {
        transition(
          s,
          state,
          { kind: 'pledge', credit: { address, amount: n } },
          preprodMs(slot),
          0n,
        );
        return true;
      } catch {
        return false;
      }
    };
    let checked = 0;
    for (const used of [0, 1, 3, 6, 7, 8])
      for (const need of [
        2000000n,
        2000001n,
        3000000n,
        3999999n,
        4000000n,
        4000001n,
        99000000n,
        250000001n,
      ]) {
        if (used === 0 ? need !== target : need > target - 125000000n) continue;
        const credits = Array.from({ length: used }, (_, i) => ({
          address: addr(i + 1),
          amount: 2000000n,
        }));
        if (used) credits[0].amount = target - need - 2000000n * BigInt(used - 1);
        const state: State = { stage: 'Funding', credits, excess: 0n, integrity: '' };
        for (const [newKey, address] of [
          [true, addr(30)],
          [false, addr(1)],
        ] as const) {
          const r = pledgeRange(s, state, newKey);
          if (!r) {
            expect(accepts(state, address, need)).toBe(false);
            continue;
          }
          expect(accepts(state, address, r.exact)).toBe(true);
          expect(accepts(state, address, r.exact + 1n)).toBe(false);
          if (r.to === null) {
            for (const n of [r.exact - 1n, r.from, 2000000n])
              if (n !== r.exact) expect(accepts(state, address, n)).toBe(false);
          } else {
            for (const n of [r.from, r.to]) expect(accepts(state, address, n)).toBe(true);
            for (const n of [r.from - 1n, r.to + 1n])
              expect(accepts(state, address, n)).toBe(false);
          }
          checked++;
        }
      }
    expect(checked).toBe(72);
    // L-11: with 3 tADA missing and seven slots open only 3 tADA is accepted.
    const late = transition(s, initial(), pledge(1, amount('997')), preprodMs(slot), 0n);
    expect(pledgeRange(s, late, true)).toEqual({ exact: 3000000n, from: 2000000n, to: null });
  });
});
describe('T03/T04 cutoff and contention', () => {
  it('prevents early refunds and late funding for both partial and complete rounds', () => {
    for (const state of [first, full]) {
      const refund: Action = { kind: 'refund', keys: [keyOf(addr(1))] };
      const deadline = { ...ctx(state), slot: cutoffSlot };
      expect(() => build(c, { ...deadline, slot: cutoffSlot - 1 }, wallet, refund)).toThrow();
      const tx = build(c, deadline, wallet, refund);
      expect(evaluate(tx.unsigned, deadline)).toHaveLength(1);
      expect(() =>
        evaluate(
          edit(tx.unsigned, b => b.set(8n, BigInt(cutoffSlot - 1))),
          deadline,
        ),
      ).toThrow();
      expect(() => build(c, deadline, wallet, { kind: 'submit' })).toThrow();
      expect(() => build(c, deadline, wallet, pledge(1, 2000000n))).toThrow();
      expect(phase(s, state, cutoffSlot)).toBe('Refundable');
    }
    const lastSlot = { ...ctx(full), slot: cutoffSlot - 1 };
    expect(build(c, lastSlot, wallet, { kind: 'submit' }).ttl).toBe(cutoffSlot);
  });
  it('rejects an incomplete, already submitted or repriced campaign', () => {
    expect(() => build(c, ctx(first), wallet, { kind: 'submit' })).toThrow();
    expect(() => build(c, ctx(submitted.next), wallet, { kind: 'submit' })).toThrow();
    expect(() => build(c, ctx(submitted.next), wallet, pledge(1, 2000000n))).toThrow();
    for (const diff of [
      { gov_action_deposit: '900000000' },
      { epoch_no: p.epoch_no + 1 },
      { gov_action_lifetime: p.gov_action_lifetime + 1 },
    ]) {
      const params = { ...p, ...diff };
      expect(() => build(c, { ...ctx(full), params }, wallet, { kind: 'submit' })).toThrow(
        /parameters/,
      );
      expect(() => build(c, { ...ctx(first), params }, wallet, pledge(1, 2000000n))).toThrow(
        /parameters/,
      );
      expect(
        build(c, { ...ctx(first), params, slot: cutoffSlot }, wallet, {
          kind: 'refund',
          keys: [keyOf(addr(1))],
        }).next.stage,
      ).toBe('Closed');
    }
  });
});
describe('T05/T06 claims, returns and conservation', () => {
  it('won’t collect before return or pay from a locked state', () => {
    expect(() =>
      build(c, { ...credited, slot: readySlot - 1 }, wallet, { kind: 'collect-return' }),
    ).toThrow();
    expect(() =>
      build(c, { ...credited, rewards: target - 1n }, wallet, { kind: 'collect-return' }),
    ).toThrow();
    expect(() => build(c, credited, wallet, { ...one, keys: [...one.keys] })).toThrow();
    const tx = build(c, { ...credited, rewards: target + 500n }, wallet, {
      kind: 'collect-return',
    });
    expect(tx.next.excess).toEqual(500n);
    expect(evaluate(tx.unsigned, { ...credited, rewards: target + 500n })).toHaveLength(2);
    expect(() =>
      evaluate(
        edit(tx.unsigned, b =>
          b.set(5n, new Map([[bytes(`f0${'ab'.repeat(28)}`), target + 500n]])),
        ),
        credited,
      ),
    ).toThrow();
  });
  it.each(['expired', 'finalized'])(
    'releases only the verified credit in either claim order after a %s return fixture',
    outcome => {
      const order = outcome === 'expired' ? [1, 2] : [2, 1];
      let state = returned;
      let paid = 0n;
      for (const i of order) {
        const action: Action = { kind: 'claim', keys: [keyOf(addr(i))] };
        const tx = build(c, ctx(state), wallet, action);
        expect(evaluate(tx.unsigned, ctx(state))).toHaveLength(1);
        paid += tx.payouts[0].amount;
        state = tx.next;
        expect(() => build(c, ctx(state), wallet, action)).toThrow();
      }
      expect(paid).toBe(target);
      expect(state.stage).toBe('Closed');
    },
  );
  it('rejects duplicate or unrelated receipts and a diverted or short payment in an actual script evaluation', () => {
    const state = ctx(returned);
    const key = keyOf(addr(1));
    for (const keys of [[], [key, key], [keyOf(addr(8))]])
      expect(() => build(c, state, wallet, { kind: 'claim', keys })).toThrow();
    const tx = build(c, state, wallet, { kind: 'claim', keys: [key] });
    for (const output of [
      [bytes(addr(8)), 125000000n],
      [bytes(addr(1)), 124999999n],
    ]) {
      const altered = edit(tx.unsigned, b => {
        (b.get(1n) as CBOR.CBOR[])[1] = output;
      });
      expect(() => evaluate(altered, state)).toThrow();
    }
    const different = campaign({ ...s, seed: `${'11'.repeat(32)}#0` });
    const wrong = build(different, state, wallet, { kind: 'claim', keys: [key] });
    expect(() => evaluate(wrong.unsigned, state)).toThrow();
  });
  it('makes a higher minimum output an external cost and preserves principal', () => {
    const partial = { ...initial(), credits: [{ address: addr(1), amount: 2000000n }] };
    const high = {
      ...ctx(partial),
      slot: cutoffSlot,
      params: { ...p, coins_per_utxo_size: '25000' },
    };
    const tx = build(c, high, wallet, { kind: 'refund', keys: [keyOf(addr(1))] });
    expect(tx.payouts[0].amount).toBe(2000000n);
    expect(tx.payouts[0].topUp).toBeGreaterThan(0n);
    expect(tx.next.excess).toBe(tx.stateTopUp);
    expect(tx.changeAmount + tx.fee + tx.topUp).toBe(wallet.funds.amount);
    expect(evaluate(tx.unsigned, high)).toHaveLength(1);
  });
  it('permits an individual claim after a batch exceeds a lowered size limit', () => {
    const all = { kind: 'claim', keys: [keyOf(addr(1)), keyOf(addr(2))] } as const;
    const size = build(c, ctx(returned), wallet, { kind: 'claim', keys: [...all.keys] }).signedSize;
    const small = { ...ctx(returned), params: { ...p, max_tx_size: size - 1 } };
    expect(() => build(c, small, wallet, { kind: 'claim', keys: [...all.keys] })).toThrow(
      /individual claim/,
    );
    expect(build(c, small, wallet, { kind: 'claim', keys: [all.keys[0]] }).payouts).toHaveLength(1);
  });
});
