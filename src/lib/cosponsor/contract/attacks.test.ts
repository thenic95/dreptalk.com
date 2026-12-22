// Each case starts from a valid transaction, changes one thing, and expects the
// compiled script to refuse it. A failure names every case that got through.

import { Data, UPLC } from '@evolution-sdk/evolution';
import { expect, it } from 'vitest';
import { blake2b224 } from '../../crypto/blake.js';
import { CAP, campaign, datum, firstPledge, utf8 } from '../campaign.js';
import { freeze } from '../chain.js';
import artifact from '../script.json';
import {
  type Action,
  addr,
  asData,
  type Body,
  build,
  bytes,
  type C,
  type Campaign,
  CBOR,
  type Context,
  c,
  change,
  coinOut,
  constr,
  creditData,
  ctx,
  cutoffSlot,
  encode,
  evaluate,
  hex,
  initial,
  keyOf,
  locked,
  outs,
  type Parts,
  p,
  part,
  pledge,
  REFSTATE,
  readySlot,
  reference,
  returned,
  type State,
  s,
  set,
  setData,
  stateOutput,
  submittedState,
  target,
  two,
  type Utxo,
  utxos,
  verdict,
  wallet,
} from './helpers.js';

type Attack = [string, (x: Parts & { next: State }) => void, ((u: Utxo[]) => Utxo[])?];
const rows: { action: string; attack: string; verdict: string }[] = [];
const state = (st: State, camp: Campaign = c) => stateOutput(camp, st);
const token = (id = c.id, name = '', n = 1n) => new Map([[bytes(id), new Map([[bytes(name), n]])]]);
const OTHER = 'ab'.repeat(28);
const FULLADDR = (i: number) => bytes(addr(i));
const proposal = (b: Body) => b.get(20n) as { value: C[][] };
function run(
  action: string,
  context: Context,
  act: Action,
  attacks: Attack[],
  w = wallet,
  camp = c,
) {
  const tx = build(camp, context, w, act);
  const base = utxos(context, camp, w);
  const n = evaluate(tx.unsigned, base).length;
  expect(n, `${action} control`).toBe(tx.budget.length);
  for (const [attack, fn, extra] of attacks) {
    const raw = change(tx.unsigned, x => fn({ ...x, next: structuredClone(tx.next) }));
    const u = extra ? extra(base) : base;
    const v = raw === tx.unsigned ? 'UNCHANGED' : verdict(raw, u);
    rows.push({ action, attack, verdict: v });
  }
}
const x0 = (st: State): State => ({ ...st });
const ttl = (n: number | null) => (x: Parts) => {
  n === null ? x.body.delete(3n) : x.body.set(3n, BigInt(n));
};
const from = (n: number | null) => (x: Parts) => {
  n === null ? x.body.delete(8n) : x.body.set(8n, BigInt(n));
};
const addOut = (o: C) => (x: Parts) => {
  outs(x.body).push(o);
};
const insertOut = (i: number, o: C) => (x: Parts) => {
  outs(x.body).splice(i, 0, o);
};
const common = (): Attack[] => [
  ['mint a second state token', x => x.body.set(9n, token())],
  ['burn the state token', x => x.body.set(9n, token(c.id, '', -1n))],
  ['extra output at script address', addOut([bytes(`70${c.id}`), 5000000n])],
  [
    'state datum as hash',
    x => {
      (outs(x.body)[0] as Body).set(2n, [0n, bytes('11'.repeat(32))]);
    },
  ],
  [
    'state without datum',
    x => {
      (outs(x.body)[0] as Body).delete(2n);
    },
  ],
  [
    'state with reference script',
    x => {
      (outs(x.body)[0] as Body).set(3n, {
        _tag: 'Tag',
        tag: 24,
        value: encode([3n, bytes(c.code)]),
      });
    },
  ],
  [
    'state at address with stake key',
    x => {
      (outs(x.body)[0] as Body).set(0n, bytes(`10${c.id}${OTHER}`));
    },
  ],
  [
    'token sent to a wallet',
    x => {
      (outs(x.body)[0] as Body).set(0n, FULLADDR(1));
    },
  ],
  [
    'state holds 1 lovelace less',
    x => {
      ((outs(x.body)[0] as Body).get(1n) as bigint[])[0] -= 1n;
    },
  ],
  [
    'state holds 1 lovelace more',
    x => {
      ((outs(x.body)[0] as Body).get(1n) as bigint[])[0] += 1n;
    },
  ],
  [
    'state carries another token',
    x => {
      ((outs(x.body)[0] as Body).get(1n) as C[])[1] = new Map([...token(), ...token(OTHER)]);
    },
  ],
  [
    'reserve removed',
    x => {
      ((outs(x.body)[0] as Body).get(1n) as bigint[])[0] -= BigInt(s.reserve);
    },
  ],
  ['adds a stake certificate', x => x.body.set(4n, set([[0n, [0n, bytes(OTHER)]]]))],
];
const withState = (fn: (st: State) => State) => (x: Parts & { next: State }) => {
  outs(x.body)[0] = state(fn(x.next));
};

it('contract attacks', () => {
  // ---------- open
  run('open', ctx(), { kind: 'create' }, [
    [
      'skip the seed',
      x => {
        (x.body.get(0n) as any).value[0] = reference(wallet.collateral.ref);
      },
    ],
    [
      'mint two tokens',
      x => {
        x.body.set(9n, token(c.id, '', 2n));
        ((outs(x.body)[0] as Body).get(1n) as C[])[1] = token(c.id, '', 2n);
      },
    ],
    [
      'mint a second name',
      x =>
        x.body.set(
          9n,
          new Map([
            [
              bytes(c.id),
              new Map([
                [new Uint8Array(), 1n],
                [bytes('aa'), 1n],
              ]),
            ],
          ]),
        ),
    ],
    [
      'mint only another name',
      x => {
        x.body.set(9n, token(c.id, 'aa'));
        ((outs(x.body)[0] as Body).get(1n) as C[])[1] = token(c.id, 'aa');
      },
    ],
    ['burn', x => x.body.set(9n, token(c.id, '', -1n))],
    [
      'start with a credit, unfunded',
      withState(st => ({ ...st, credits: [{ address: addr(9), amount: 100000000n }] })),
    ],
    ['start submitted', withState(st => ({ ...st, stage: 'Submitted' }))],
    ['start returned', withState(st => ({ ...st, stage: 'Returned' }))],
    ['start with excess', withState(st => ({ ...st, excess: 1000000n }))],
    ['start with integrity set', withState(st => ({ ...st, integrity: 'aa'.repeat(32) }))],
    ['no certificate', x => x.body.delete(4n)],
    ['register another script', x => x.body.set(4n, set([[0n, [1n, bytes(OTHER)]]]))],
    ['register the hash as a key', x => x.body.set(4n, set([[0n, [0n, bytes(c.id)]]]))],
    [
      'register plus a second certificate',
      x =>
        x.body.set(
          4n,
          set([
            [0n, [1n, bytes(c.id)]],
            [0n, [0n, bytes(OTHER)]],
          ]),
        ),
    ],
    ['unregister instead', x => x.body.set(4n, set([[1n, [1n, bytes(c.id)]]]))],
    ['open at cutoff + 1', ttl(cutoffSlot + 1)],
    ['open without upper bound', ttl(null)],
    [
      'open with a proposal',
      x =>
        x.body.set(
          20n,
          set([[target, bytes(`f0${c.id}`), [6n], [s.anchorUrl, bytes(s.anchorHash)]]]),
        ),
    ],
    ['open with a withdrawal', x => x.body.set(5n, new Map([[bytes(`e0${OTHER}`), 5n]]))],
    ...common().filter(a => !/mint|burn|certificate/.test(a[0])),
  ]);
  // bad settings need a script instantiated outside the TypeScript checks
  const raw = (o: {
    target?: bigint;
    minimum?: bigint;
    reserve?: bigint;
    cutoffMs?: number;
    earliest?: number;
    commitment?: string;
    hash?: string;
    url?: string;
  }) => {
    const param = constr(
      0,
      constr(0, ...reference(s.seed)),
      bytes(o.commitment ?? c.commitment),
      BigInt(o.cutoffMs ?? s.cutoffMs),
      BigInt(o.earliest ?? s.earliestReturnMs),
      o.target ?? target,
      o.reserve ?? BigInt(s.reserve),
      o.minimum ?? BigInt(s.minimum),
      utf8(o.url ?? s.anchorUrl),
      bytes(o.hash ?? s.anchorHash),
    );
    const code = hex(
      CBOR.fromCBORHex(
        UPLC.applyParamsToScript(hex(encode(bytes(artifact.compiledCode))), [param]),
      ) as Uint8Array,
    );
    return {
      ...c,
      code,
      id: hex(blake2b224(bytes(`03${code}`))),
      s: { ...s, reserve: String(o.reserve ?? s.reserve) },
    } as Campaign;
  };
  const settings: [string, Parameters<typeof raw>[0], boolean][] = [
    ['control: normal settings', {}, true],
    ['target below minimum', { target: 1000000n }, false],
    ['zero minimum', { minimum: 0n }, false],
    ['zero reserve', { reserve: 0n }, false],
    ['return at cutoff', { earliest: s.cutoffMs }, false],
    ['return before cutoff', { earliest: s.cutoffMs - 1 }, false],
    ['short commitment', { commitment: 'aa' }, false],
    ['short anchor hash', { hash: 'aa' }, false],
    ['url of 23 bytes', { url: 'x'.repeat(23) }, false],
    ['url of 24 bytes', { url: 'x'.repeat(24) }, true],
    ['url of 128 bytes', { url: 'x'.repeat(128) }, true],
    ['url of 129 bytes', { url: 'x'.repeat(129) }, false],
  ];
  for (const [name, o, ok] of settings) {
    const camp = raw(o);
    const tx = build(c, ctx(), wallet, { kind: 'create' });
    const r = change(tx.unsigned, x => {
      outs(x.body)[0] = stateOutput(camp, initial());
      x.body.set(4n, set([[0n, [1n, bytes(camp.id)]]]));
      x.body.set(9n, token(camp.id));
      x.witness.set(7n, set([bytes(camp.code)]));
    });
    const v = verdict(r, utxos(ctx()));
    rows.push({
      action: 'open settings',
      attack: name,
      verdict: ok === v.startsWith('ACCEPTED 1') ? (ok ? 'CONTROL ok' : v) : `UNEXPECTED ${v}`,
    });
  }
  // ---------- pledge
  // An even share of the target, so the fixtures also satisfy a minimum first pledge.
  const amt = target / 8n;
  const own = part.credits[0].amount;
  const open = target - own - part.credits[1].amount;
  const credit = (i: number, n: bigint) => ({ address: addr(i), amount: n });
  const badPledge =
    (cr: { address: string; amount: bigint }, base: State, next: State): Attack[1] =>
    x => {
      outs(x.body)[0] = state(next);
      setData(
        x.redeemers,
        0n,
        asData(
          constr(
            0,
            constr(0, bytes(cr.address.slice(2, 58)), bytes(cr.address.slice(58)), cr.amount),
          ),
        ),
      );
      void base;
    };
  const rawCredit = (x: Parts, key: string, stake: string) => {
    const cd = (k: string, st: string, n: bigint) => constr(0, bytes(k), bytes(st), n);
    const d = constr(
      0,
      constr(0),
      [...part.credits.map(y => creditData(y)), cd(key, stake, amt)],
      0n,
      new Uint8Array(),
    );
    (outs(x.body)[0] as Body).set(2n, [1n, { _tag: 'Tag', tag: 24, value: Data.toCBORBytes(d) }]);
    setData(x.redeemers, 0n, asData(constr(0, cd(key, stake, amt))));
    x.body.set(14n, set([bytes(key)]));
  };
  {
    // same construction with a full-length stake key must be accepted
    const tx = build(c, ctx(part), wallet, pledge(1, amt));
    expect(
      verdict(
        change(tx.unsigned, x => rawCredit(x, '77'.repeat(28), 'aa'.repeat(28))),
        utxos(ctx(part)),
      ),
    ).toBe('ACCEPTED 1');
    // stages that are only reachable after the cutoff, offered before it
    for (const stage of ['Refunding', 'Returned'] as const)
      rows.push({
        action: 'pledge',
        attack: `into ${stage}`,
        verdict: verdict(
          change(tx.unsigned, x => {
            outs(x.body)[0] = state({ ...x0(tx.next), stage });
          }),
          utxos(ctx({ ...part, stage })),
        ),
      });
  }
  run('pledge', ctx(part), pledge(1, amt), [
    ['credited key did not sign', x => x.body.delete(14n)],
    ['another key signed', x => x.body.set(14n, set([bytes(keyOf(addr(2)))]))],
    [
      'credit a key that did not sign',
      badPledge(credit(3, amt), part, { ...part, credits: [...part.credits, credit(3, amt)] }),
    ],
    [
      'state shows more than redeemer',
      withState(st => ({
        ...st,
        credits: st.credits.map((y, i) => (i ? y : { ...y, amount: y.amount + 1n })),
      })),
    ],
    [
      'credited but not paid',
      x => {
        ((outs(x.body)[0] as Body).get(1n) as bigint[])[0] -= amt;
      },
    ],
    [
      'move principal from another contributor',
      withState(st => ({
        ...st,
        credits: [
          { ...st.credits[0], amount: st.credits[0].amount + 5000000n },
          { ...st.credits[1], amount: st.credits[1].amount - 5000000n },
        ],
      })),
    ],
    ['reorder credits', withState(st => ({ ...st, credits: [...st.credits].reverse() }))],
    ['drop another contributor', withState(st => ({ ...st, credits: st.credits.slice(0, 1) }))],
    [
      'change own payout stake',
      withState(st => ({
        ...st,
        credits: [{ ...st.credits[0], address: `${addr(1).slice(0, 58)}${OTHER}` }, st.credits[1]],
      })),
    ],
    ['set excess', withState(st => ({ ...st, excess: 1n }))],
    ['set integrity', withState(st => ({ ...st, integrity: 'aa' }))],
    ['jump to submitted', withState(st => ({ ...st, stage: 'Submitted' }))],
    ['jump to returned', withState(st => ({ ...st, stage: 'Returned' }))],
    [
      'below minimum',
      badPledge(credit(1, BigInt(s.minimum) - 1n), part, {
        ...part,
        credits: [credit(1, own + BigInt(s.minimum) - 1n), part.credits[1]],
      }),
    ],
    [
      'negative pledge',
      badPledge(credit(1, -50000000n), part, {
        ...part,
        credits: [credit(1, own - 50000000n), part.credits[1]],
      }),
    ],
    ['zero pledge', badPledge(credit(1, 0n), part, part)],
    [
      'above target',
      badPledge(credit(1, target), part, {
        ...part,
        credits: [credit(1, own + target), part.credits[1]],
      }),
    ],
    [
      'leave 1 lovelace',
      badPledge(credit(1, open - 1n), part, {
        ...part,
        credits: [credit(1, own + open - 1n), part.credits[1]],
      }),
    ],
    [
      'top up with other stake key',
      badPledge({ address: `${addr(1).slice(0, 58)}${OTHER}`, amount: amt }, part, {
        ...part,
        credits: [credit(1, own + amt), part.credits[1]],
      }),
    ],
    [
      'short stake key',
      badPledge({ address: `${addr(1).slice(0, 58)}aa`, amount: amt }, part, {
        ...part,
        credits: [credit(1, own + amt), part.credits[1]],
      }),
    ],
    [
      'new key one lovelace below its smallest pledge',
      x => {
        const n = firstPledge(s, part) - 1n;
        outs(x.body)[0] = state({ ...part, credits: [...part.credits, credit(3, n)] });
        setData(x.redeemers, 0n, asData(constr(0, creditData(credit(3, n)))));
        x.body.set(14n, set([bytes(keyOf(addr(3)))]));
      },
    ],
    [
      'new key with short stake key',
      x => rawCredit(x, keyOf(addr(1)).replace(/^../, '77'), 'aabb'),
    ],
    ['late by one slot', ttl(cutoffSlot + 1)],
    ['no upper bound', ttl(null)],
    [
      'with a proposal',
      x =>
        x.body.set(
          20n,
          set([[target, bytes(`f0${c.id}`), [6n], [s.anchorUrl, bytes(s.anchorHash)]]]),
        ),
    ],
    ['with a withdrawal', x => x.body.set(5n, new Map([[bytes(`e0${OTHER}`), 5n]]))],
    [
      'wrong action: pay',
      x => setData(x.redeemers, 0n, asData(constr(3, [bytes(keyOf(addr(1)))]))),
    ],
    ['wrong action: collect', x => setData(x.redeemers, 0n, asData(constr(2)))],
    ['unknown action', x => setData(x.redeemers, 0n, asData(constr(4)))],
    ...common(),
  ]);
  // The key before the last one. Credits just below the minimum leave enough
  // for a last pledge that is allowed on its own but leaves a remainder.
  const before: State = {
    ...initial(),
    credits: Array.from({ length: CAP - 1 }, (_, i) => credit(i + 1, 9800000n)),
  };
  const rest = target - 9800000n * BigInt(CAP - 1);
  const left = BigInt(s.minimum);
  const last = { ...wallet, funds: { ...wallet.funds, address: addr(CAP) } };
  run(
    'last pledge',
    ctx(before),
    pledge(CAP, rest),
    [
      [
        'last key leaves a remainder',
        x => {
          outs(x.body)[0] = state({
            ...before,
            credits: [...before.credits, credit(CAP, rest - left)],
          });
          setData(x.redeemers, 0n, asData(constr(0, creditData(credit(CAP, rest - left)))));
        },
      ],
    ],
    last,
  );
  const full = { ...before, credits: [...before.credits, credit(CAP, rest - left)] };
  const fullTx = change(build(c, ctx(before), last, pledge(CAP, rest)).unsigned, x => {
    outs(x.body)[0] = state({ ...full, credits: [...full.credits, credit(CAP + 1, left)] });
    x.body.set(14n, set([bytes(keyOf(addr(CAP + 1)))]));
    setData(x.redeemers, 0n, asData(constr(0, creditData(credit(CAP + 1, left)))));
  });
  rows.push({
    action: 'last pledge',
    attack: 'one key above the cap',
    verdict: verdict(fullTx, utxos(ctx(full), c, last)),
  });
  // ---------- submit
  run('submit', ctx(two), { kind: 'submit' }, [
    [
      'other URL',
      x => {
        proposal(x.body).value[0][3] = [`ipfs://${'x'.repeat(52)}`, bytes(s.anchorHash)];
      },
    ],
    [
      'other anchor hash',
      x => {
        proposal(x.body).value[0][3] = [s.anchorUrl, bytes('ab'.repeat(32))];
      },
    ],
    [
      'no anchor',
      x => {
        proposal(x.body).value[0][3] = null as unknown as C;
      },
    ],
    [
      'other return script',
      x => {
        proposal(x.body).value[0][1] = bytes(`f0${OTHER}`);
      },
    ],
    [
      'return to a key',
      x => {
        proposal(x.body).value[0][1] = bytes(`e0${c.id}`);
      },
    ],
    [
      'mainnet return',
      x => {
        proposal(x.body).value[0][1] = bytes(`f1${c.id}`);
      },
    ],
    [
      'other deposit',
      x => {
        proposal(x.body).value[0][0] = target - 1n;
      },
    ],
    [
      'no-confidence action',
      x => {
        proposal(x.body).value[0][2] = [3n, null as unknown as C];
      },
    ],
    [
      'treasury action',
      x => {
        proposal(x.body).value[0][2] = [
          2n,
          new Map([[bytes(`e0${OTHER}`), 5n]]),
          null as unknown as C,
        ];
      },
    ],
    [
      'two proposals',
      x => {
        const v = proposal(x.body).value;
        v.push([
          target,
          bytes(`f0${c.id}`),
          [6n],
          ['ipfs://other-other-other-other', bytes(s.anchorHash)],
        ]);
      },
    ],
    ['no proposal', x => x.body.delete(20n)],
    [
      'credits changed',
      withState(st => ({
        ...st,
        credits: [{ ...st.credits[0], address: addr(9) }, st.credits[1]],
      })),
    ],
    ['credits dropped', withState(st => ({ ...st, credits: [] }))],
    ['excess set', withState(st => ({ ...st, excess: 5n }))],
    ['stage kept as funding', withState(st => ({ ...st, stage: 'Funding' }))],
    ['integrity in state differs', withState(st => ({ ...st, integrity: 'ab'.repeat(32) }))],
    ['integrity field differs', x => x.body.set(11n, bytes('ab'.repeat(32)))],
    [
      'late: body and redeemer',
      x => {
        x.body.set(3n, BigInt(cutoffSlot + 1));
        for (const v of x.redeemers.values()) void v;
      },
    ],
    ['late: no upper bound', ttl(null)],
    ['auxiliary data hash', x => x.body.set(7n, bytes('99'.repeat(32)))],
    ['lower bound added', x => x.body.set(8n, BigInt(cutoffSlot - 300))],
    ['treasury donation', x => x.body.set(22n, 5n)],
    ['required signer added', x => x.body.set(14n, set([bytes(OTHER)]))],
    ['reference input added', x => x.body.set(18n, set([reference(wallet.collateral.ref)]))],
    [
      'third input',
      x => {
        (x.body.get(0n) as any).value.push(reference(wallet.collateral.ref));
      },
    ],
    ['third output', addOut([FULLADDR(1), 5000000n])],
    [
      'change redirected',
      x => {
        outs(x.body)[1] = [FULLADDR(9), (outs(x.body)[1] as C[])[1]];
      },
    ],
    ['collateral swapped', x => x.body.set(13n, set([reference(wallet.funds.ref)]))],
    ['mainnet body', x => x.body.set(15n, 1n)],
    ...common(),
  ]);
  // consistent late submission: rebuild the redeemer with the later ttl as well
  {
    const tx = build(c, ctx(two), wallet, { kind: 'submit' });
    const late = change(tx.unsigned, x => {
      x.body.set(3n, BigInt(cutoffSlot + 1));
      setData(
        x.redeemers,
        0n,
        asData(
          constr(
            1,
            BigInt(cutoffSlot + 1),
            constr(0, ...reference(wallet.collateral.ref)),
            tx.collateral,
            tx.collateralInput - tx.collateral,
          ),
        ),
      );
    });
    rows.push({
      action: 'submit',
      attack: 'late with matching redeemer',
      verdict: verdict(late, utxos(ctx(two))),
    });
    const under = change(tx.unsigned, x => {
      outs(x.body)[0] = state({ ...part, stage: 'Submitted', integrity: tx.next.integrity });
    });
    rows.push({
      action: 'submit',
      attack: 'below target',
      verdict: verdict(under, utxos(ctx(part))),
    });
  }
  // state data sizes on both sides of the one-byte length limit
  for (const want of [255, 256]) {
    let done = false;
    for (let k = 0; k < 4000 && !done; k++) {
      const n = want === 256 ? 5 : 2 + (k % 3);
      const sizes = [200000000n, 5000000000n];
      const credits = Array.from({ length: n }, (_, i) => ({
        address: want === 256 || (k >> (i + 2)) & 1 ? `60${keyOf(addr(i + 1))}` : addr(i + 1),
        amount: sizes[(k >> (i + 6)) & 1],
      }));
      const sum = credits.reduce((q, y) => q + y.amount, 0n);
      const st: State = { ...initial(), credits };
      if (datum({ ...st, stage: 'Submitted', integrity: 'ab'.repeat(32) }).length !== want)
        continue;
      const params = { ...p, gov_action_deposit: String(sum) };
      const camp = freeze(params, s.seed, 'audit', s.anchorUrl, `size${want}`, cutoffSlot);
      const context = { ...ctx(st), params };
      const tx = build(camp, context, wallet, { kind: 'submit' });
      const v = verdict(tx.unsigned, utxos(context, camp));
      done = true;
      rows.push({
        action: 'submit sizes',
        attack: `state data of ${want} bytes`,
        verdict: v === 'ACCEPTED 1' ? 'CONTROL ok' : `UNEXPECTED ${v}`,
      });
    }
    if (!done)
      rows.push({
        action: 'submit sizes',
        attack: `state data of ${want} bytes`,
        verdict: 'NOT REACHABLE',
      });
  }
  // ---------- collect
  const col = ctx(submittedState, { slot: readySlot, rewards: target + 500n });
  run('collect', col, { kind: 'collect-return' }, [
    ['one slot early', from(readySlot - 1)],
    ['no lower bound', from(null)],
    ['other account', x => x.body.set(5n, new Map([[bytes(`f0${OTHER}`), target + 500n]]))],
    [
      'unrelated key account',
      x => {
        x.body.set(5n, new Map([[bytes(`e0${OTHER}`), target + 500n]]));
        for (const k of [...x.redeemers.keys()])
          if ((k as bigint[])[0] === 3n) x.redeemers.delete(k);
      },
    ],
    [
      'balance below target',
      x => {
        x.body.set(5n, new Map([[bytes(`f0${c.id}`), target - 1n]]));
        outs(x.body)[0] = state({ ...x.next, excess: 0n });
      },
    ],
    ['keep the surplus', withState(st => ({ ...st, excess: 0n }))],
    ['keep one lovelace of surplus', withState(st => ({ ...st, excess: 499n }))],
    ['negative excess', withState(st => ({ ...st, excess: -5n }))],
    [
      'second withdrawal',
      x => {
        const w = x.body.get(5n) as Map<C, C>;
        w.set(bytes(`e0${OTHER}`), 7n);
      },
    ],
    [
      'no withdrawal',
      x => {
        x.body.delete(5n);
        for (const k of [...x.redeemers.keys()])
          if ((k as bigint[])[0] === 3n) x.redeemers.delete(k);
      },
    ],
    [
      'credits changed',
      withState(st => ({
        ...st,
        credits: [{ ...st.credits[0], address: addr(9) }, st.credits[1]],
      })),
    ],
    [
      'amounts moved',
      withState(st => ({
        ...st,
        credits: [
          { ...st.credits[0], amount: st.credits[0].amount + 5n },
          { ...st.credits[1], amount: st.credits[1].amount - 5n },
        ],
      })),
    ],
    ['straight to closed', withState(st => ({ ...st, stage: 'Closed', credits: [] }))],
    ['stay submitted', withState(st => ({ ...st, stage: 'Submitted' }))],
    ['integrity dropped', withState(st => ({ ...st, integrity: '' }))],
    [
      'with a proposal',
      x =>
        x.body.set(
          20n,
          set([[target, bytes(`f0${c.id}`), [6n], [s.anchorUrl, bytes(s.anchorHash)]]]),
        ),
    ],
    [
      'withdraw without spending the state',
      x => {
        (x.body.get(0n) as any).value = [reference(wallet.funds.ref)];
        outs(x.body).splice(0, 1);
        for (const k of [...x.redeemers.keys()])
          if ((k as bigint[])[0] === 0n) x.redeemers.delete(k);
      },
    ],
    ...common(),
  ]);
  for (const [name, st] of [
    ['funding', two],
    ['returned', returned],
  ] as const) {
    const tx = build(c, col, wallet, { kind: 'collect-return' });
    rows.push({
      action: 'collect',
      attack: `from ${name}`,
      verdict: verdict(
        change(tx.unsigned, x => {
          outs(x.body)[0] = state({ ...tx.next, integrity: st.integrity });
        }),
        utxos({ ...col, current: { ref: REFSTATE, state: st } }),
      ),
    });
  }
  // ---------- claim and refund
  const key = (i: number) => keyOf(addr(i));
  const pays = (name: string, context: Context, kind: 'claim' | 'refund') => {
    const credits = context.current!.state.credits;
    run(`${name} one`, context, { kind, keys: [key(1)] }, [
      [
        'redirect',
        x => {
          outs(x.body)[1] = [FULLADDR(9), credits[0].amount];
        },
      ],
      [
        'redirect stake part',
        x => {
          outs(x.body)[1] = [bytes(`${addr(1).slice(0, 58)}${OTHER}`), credits[0].amount];
        },
      ],
      [
        'drop stake part',
        x => {
          outs(x.body)[1] = [bytes(`60${key(1)}`), credits[0].amount];
        },
      ],
      [
        'pay to script with same hash',
        x => {
          outs(x.body)[1] = [bytes(`70${key(1)}`), credits[0].amount];
        },
      ],
      [
        'one lovelace short',
        x => {
          outs(x.body)[1] = [FULLADDR(1), credits[0].amount - 1n];
        },
      ],
      [
        'payout removed, change counts',
        x => {
          outs(x.body).splice(1, 1);
        },
      ],
      [
        'payout after change',
        x => {
          const o = outs(x.body);
          [o[1], o[2]] = [o[2], o[1]];
          outs(x.body)[1] = [FULLADDR(9), (outs(x.body)[1] as C[])[1]];
        },
      ],
      ['extra output between', insertOut(1, [FULLADDR(9), 5000000n])],
      ['extra output last', addOut([FULLADDR(9), 5000000n])],
      [
        'state not first',
        x => {
          const o = outs(x.body);
          [o[0], o[1]] = [o[1], o[0]];
        },
      ],
      [
        'state last, change first',
        x => {
          const [a, b, d] = outs(x.body);
          outs(x.body).splice(0, 3, d, b, a);
        },
      ],
      [
        'reference script attached to payout',
        x => {
          outs(x.body)[1] = new Map<bigint, C>([
            [0n, FULLADDR(1)],
            [1n, credits[0].amount],
            [3n, { _tag: 'Tag', tag: 24, value: encode([3n, bytes(c.code)]) }],
          ]);
        },
      ],
      [
        'pay nobody',
        x => {
          setData(x.redeemers, 0n, asData(constr(3, [])));
          outs(x.body).splice(1, 1);
          outs(x.body)[0] = state({
            ...context.current!.state,
            stage: kind === 'claim' ? 'Returned' : 'Refunding',
          });
        },
      ],
      [
        'token attached to payout',
        x => {
          outs(x.body)[1] = [FULLADDR(1), [credits[0].amount, token(OTHER)]];
        },
      ],
      [
        'datum attached to payout',
        x => {
          outs(x.body)[1] = new Map<bigint, C>([
            [0n, FULLADDR(1)],
            [1n, credits[0].amount],
            [2n, [1n, { _tag: 'Tag', tag: 24, value: bytes('01') }]],
          ]);
        },
      ],
      [
        'datum hash attached to payout',
        x => {
          outs(x.body)[1] = new Map<bigint, C>([
            [0n, FULLADDR(1)],
            [1n, credits[0].amount],
            [2n, [0n, bytes('11'.repeat(32))]],
          ]);
        },
      ],
      [
        'keep own credit',
        withState(() => ({
          ...context.current!.state,
          stage: kind === 'claim' ? 'Returned' : 'Refunding',
        })),
      ],
      [
        'drop the other contributor too',
        withState(st => ({ ...st, stage: 'Closed', credits: [] })),
      ],
      [
        'shrink the other credit',
        withState(st => ({
          ...st,
          credits: [{ ...st.credits[0], amount: st.credits[0].amount - 5n }],
        })),
      ],
      ['close early', withState(st => ({ ...st, stage: 'Closed' }))],
      ['reopen funding', withState(st => ({ ...st, stage: 'Funding' }))],
      ['mark submitted to free the balance', withState(st => ({ ...st, stage: 'Submitted' }))],
      [
        'swap returned and refunding',
        withState(st => ({ ...st, stage: st.stage === 'Returned' ? 'Refunding' : 'Returned' })),
      ],
      ['lower excess', withState(st => ({ ...st, excess: st.excess - 1n }))],
      ['change integrity', withState(st => ({ ...st, integrity: 'cd'.repeat(32) }))],
      ['no keys', x => setData(x.redeemers, 0n, asData(constr(3, [])))],
      ['unknown key', x => setData(x.redeemers, 0n, asData(constr(3, [bytes(key(9))])))],
      [
        'same key twice',
        x => setData(x.redeemers, 0n, asData(constr(3, [bytes(key(1)), bytes(key(1))]))),
      ],
      [
        'same key twice, two payouts listed',
        x => {
          setData(x.redeemers, 0n, asData(constr(3, [bytes(key(1)), bytes(key(1))])));
          outs(x.body).splice(2, 0, [FULLADDR(1), credits[0].amount]);
        },
      ],
      [
        'known and unknown key',
        x => {
          setData(x.redeemers, 0n, asData(constr(3, [bytes(key(1)), bytes(key(9))])));
          outs(x.body).splice(2, 0, [FULLADDR(9), credits[0].amount]);
        },
      ],
      ['with a withdrawal', x => x.body.set(5n, new Map([[bytes(`e0${OTHER}`), 5n]]))],
      [
        'with a proposal',
        x =>
          x.body.set(
            20n,
            set([[target, bytes(`f0${c.id}`), [6n], [s.anchorUrl, bytes(s.anchorHash)]]]),
          ),
      ],
      ...common(),
    ]);
    run(`${name} batch`, context, { kind, keys: [key(1), key(2)] }, [
      [
        'swap payout order',
        x => {
          const o = outs(x.body);
          [o[1], o[2]] = [o[2], o[1]];
        },
      ],
      [
        'one payout covers both',
        x => {
          outs(x.body).splice(2, 1);
        },
      ],
      [
        'all to first',
        x => {
          outs(x.body)[2] = [FULLADDR(1), credits[1].amount];
        },
      ],
      [
        'second short, first over',
        x => {
          outs(x.body)[1] = [FULLADDR(1), credits[0].amount + 5n];
          outs(x.body)[2] = [FULLADDR(2), credits[1].amount - 5n];
        },
      ],
    ]);
  };
  pays('claim', ctx({ ...returned, excess: 500n }), 'claim');
  pays('refund', ctx(part, { slot: cutoffSlot }), 'refund');
  run('refund one', ctx(part, { slot: cutoffSlot }), { kind: 'refund', keys: [key(1)] }, [
    ['one slot early', from(cutoffSlot - 1)],
    ['no lower bound', from(null)],
  ]);
  run('refund one', ctx(two, { slot: cutoffSlot }), { kind: 'refund', keys: [key(1)] }, [
    ['fully funded, one slot early', from(cutoffSlot - 1)],
  ]);
  {
    const tx = build(c, ctx(returned), wallet, { kind: 'claim', keys: [key(1)] });
    for (const [n, st] of [
      ['submitted', submittedState],
      ['closed', { ...returned, stage: 'Closed', credits: [] }],
    ] as [string, State][])
      rows.push({
        action: 'claim one',
        attack: `pay from ${n}`,
        verdict: verdict(tx.unsigned, utxos(ctx(st))),
      });
    const late = change(tx.unsigned, x => from(cutoffSlot + 5)(x));
    rows.push({
      action: 'claim one',
      attack: 'pay from submitted after cutoff',
      verdict: verdict(late, utxos(ctx(submittedState))),
    });
  }
  // ---------- cross-campaign, untokened and other purposes
  {
    const c2 = campaign({ ...s, seed: `${'34'.repeat(32)}#0` });
    const ref2 = `${'aa'.repeat(32)}#0`;
    const tx = build(c, ctx(returned), wallet, { kind: 'claim', keys: [key(1)] });
    const both = change(tx.unsigned, x => {
      (x.body.get(0n) as any).value.push(reference(ref2));
      x.redeemers.set([0n, 2n], [...(x.redeemers.values().next().value as C[])]);
      outs(x.body).splice(
        1,
        0,
        stateOutput(c2, { ...returned, credits: returned.credits.slice(1) }),
      );
      x.witness.set(7n, set([bytes(c.code), bytes(c2.code)]));
    });
    rows.push({
      action: 'any',
      attack: 'two campaigns, one payout',
      verdict: verdict(both, [...utxos(ctx(returned)), [ref2, stateOutput(c2, returned)]]),
    });
    const bare = utxos(ctx(returned)).map(
      ([r, o]) =>
        (r === REFSTATE
          ? [
              r,
              new Map<bigint, C>([
                [0n, bytes(`70${c.id}`)],
                [1n, locked(s, returned)],
                [2n, (o as Body).get(2n)!],
              ]),
            ]
          : [r, o]) as Utxo,
    );
    rows.push({
      action: 'any',
      attack: 'spend script output without token',
      verdict: verdict(tx.unsigned, bare),
    });
    const stray = `${'bb'.repeat(32)}#0`;
    const withStray = change(tx.unsigned, x => {
      (x.body.get(0n) as any).value.push(reference(stray));
      x.redeemers.set([0n, 2n], [...(x.redeemers.values().next().value as C[])]);
    });
    rows.push({
      action: 'any',
      attack: 'sweep a stray script output',
      verdict: verdict(withStray, [
        ...utxos(ctx(returned)),
        [
          stray,
          new Map<bigint, C>([
            [0n, bytes(`70${c.id}`)],
            [1n, 9000000n],
            [2n, (stateOutput(c, returned) as Body).get(2n)!],
          ]),
        ],
      ]),
    });
    const solo = (tag: bigint, fn: (b: Body) => void) =>
      change(tx.unsigned, x => {
        (x.body.get(0n) as any).value = [reference(wallet.funds.ref)];
        outs(x.body).splice(0, 2);
        x.redeemers.clear();
        x.redeemers.set([tag, 0n], [asData(constr(0)), [2000000n, 900000000n]]);
        fn(x.body);
      });
    const u = [coinOut(wallet.funds), coinOut(wallet.collateral)];
    const script = [1n, bytes(c.id)];
    rows.push({
      action: 'other purpose',
      attack: 'unregister the return account',
      verdict: verdict(
        solo(2n, b => b.set(4n, set([[1n, script]]))),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'unregister with explicit deposit',
      verdict: verdict(
        solo(2n, b => b.set(4n, set([[8n, script, 2000000n]]))),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'register with explicit deposit',
      verdict: verdict(
        solo(2n, b => b.set(4n, set([[7n, script, 2000000n]]))),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'delegate stake',
      verdict: verdict(
        solo(2n, b => b.set(4n, set([[2n, script, bytes(OTHER)]]))),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'delegate vote',
      verdict: verdict(
        solo(2n, b => b.set(4n, set([[9n, script, [2n]]]))),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'register as DRep',
      verdict: verdict(
        solo(2n, b => b.set(4n, set([[16n, script, 500000000n, null as unknown as C]]))),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'vote as script DRep',
      verdict: verdict(
        solo(4n, b =>
          b.set(
            19n,
            new Map([
              [
                [3n, bytes(c.id)],
                new Map([[reference(wallet.funds.ref), [1n, null as unknown as C]]]),
              ],
            ]),
          ),
        ),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'mint later without seed',
      verdict: verdict(
        solo(1n, b => {
          b.set(9n, token());
          outs(b).unshift(stateOutput(c, initial()));
          b.set(4n, set([[0n, script]]));
          b.set(0n, set([reference(wallet.collateral.ref)]));
        }),
        u,
      ),
    });
    rows.push({
      action: 'other purpose',
      attack: 'withdraw alone',
      verdict: verdict(
        solo(3n, b => b.set(5n, new Map([[bytes(`f0${c.id}`), target]]))),
        u,
      ),
    });
  }
  // The offline decoder refuses a missing anchor before the script can run.
  const decoder = 'submit | no anchor';
  const passed = rows
    .filter(r => !/^(SCRIPT |CONTROL ok)/.test(r.verdict))
    .map(r => `${r.action} | ${r.attack}`)
    .filter(x => x !== decoder);
  expect(passed).toEqual([]);
  expect(rows).toHaveLength(281);
}, 120_000);
