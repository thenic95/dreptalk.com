// @vitest-environment happy-dom
// One case per guard. Each expects the guard's own message, so a case fails
// when its guard is removed even if a later check would also refuse.
import { CBOR } from '@evolution-sdk/evolution';
import { Storage } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hexToBytes as bytes, bytesToHex as hex } from '../crypto/hex.js';
import {
  addr,
  c,
  cutoffSlot,
  ledger,
  metadata,
  params,
  pledge,
  readySlot,
  s,
  slot,
  target,
  url,
  wallet,
} from './__tests__/example.js';
import { bridge } from './__tests__/wallet.js';
import { asData, build, type Context, type Preview, set, verifyEvaluation } from './builder.js';
import {
  constr,
  creditData,
  digest,
  encode,
  initial,
  instantiate,
  keyOf,
  preprodMs,
  readDatum,
  reference,
  transition,
} from './campaign.js';
import { type Event, event, head, type Koios, readChain, reconcile } from './chain.js';
import { type FormFields, openReview, readPublication, sign, verifyView } from './client.js';
import { connect, getPending, pendingKey, signAndRelay, withWitnesses } from './wallet.js';

type Body = Map<bigint, CBOR.CBOR>;
// The opening tests compile the script several times. Allow for a busy machine.
vi.setConfig({ testTimeout: 60_000 });
const at = (n: number) => vi.spyOn(Date, 'now').mockReturnValue(preprodMs(n));
beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage());
  at(slot);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const half = 400000000n;
function round() {
  const l = ledger();
  const create = l.next({ kind: 'create' });
  const one = l.next(pledge(1, half));
  const two = l.next(pledge(2, target - half));
  const submit = l.next({ kind: 'submit' });
  l.h.slot = readySlot;
  l.h.rewards = target;
  const collect = l.next({ kind: 'collect-return' });
  const claim = l.next({ kind: 'claim', keys: [keyOf(addr(1))] });
  return { l, create, one, two, submit, collect, claim };
}
const raw = (body: Body, valid = true) => hex(encode([body, new Map(), valid, null]));
const read = (body: Body, valid = true) => event(c, digest(encode(body)), raw(body, valid));
function changed(tx: Preview, fn: (body: Body, outputs: CBOR.CBOR[]) => void) {
  const body = (CBOR.fromCBORHex(tx.unsigned) as [Body])[0];
  fn(body, body.get(1n) as CBOR.CBOR[]);
  return body;
}

describe('confirmed transaction guards', () => {
  const r = round();
  const state = (outputs: CBOR.CBOR[]) => outputs[0] as Body;
  const value = (outputs: CBOR.CBOR[]) => state(outputs).get(1n) as [bigint, CBOR.CBOR];
  const cases: [string, Preview, (body: Body, outputs: CBOR.CBOR[]) => void][] = [
    ['Missing transaction outputs.', r.one, b => b.set(1n, 5n)],
    [
      'Invalid campaign NFT.',
      r.one,
      (_, o) => {
        value(o)[1] = new Map([[bytes(c.id), new Map([[new Uint8Array(), 2n]])]]);
      },
    ],
    ['Missing inline datum.', r.one, (_, o) => state(o).set(2n, [0n, bytes('11'.repeat(32))])],
    [
      'Unreconciled script value.',
      r.one,
      (_, o) => {
        value(o)[0] += 1n;
      },
    ],
    ['Missing or ambiguous campaign state.', r.one, (_, o) => o.shift()],
    [
      'Confirmed proposal does not match the funded action.',
      r.submit,
      b => {
        (b.get(20n) as { value: CBOR.CBOR[][] }).value[0][0] = target - 1n;
      },
    ],
    ['Unexpected proposal.', r.one, b => b.set(20n, set([[target]]))],
    ['Wrong transaction network.', r.one, b => b.set(15n, 1n)],
    ['Missing or late campaign deadline.', r.one, b => b.set(3n, BigInt(cutoffSlot + 1))],
    ['Missing or late campaign deadline.', r.one, b => b.delete(3n)],
    ['Missing campaign stake registration.', r.create, b => b.delete(4n)],
    ['Script integrity mismatch.', r.submit, b => b.set(11n, bytes('ab'.repeat(32)))],
    [
      'Unexpected withdrawal.',
      r.collect,
      b => (b.get(5n) as Map<Uint8Array, bigint>).set(bytes(`e0${'ab'.repeat(28)}`), 5n),
    ],
    ['Missing network fee.', r.one, b => b.set(2n, 0n)],
  ];
  it.each(cases)('%s (%#)', (reason, tx, fn) => {
    expect(read(changed(tx, () => {})).hash).toBe(tx.txId);
    expect(() => read(changed(tx, fn))).toThrow(reason);
  });
  it('refuses a transaction marked as failed', () => {
    expect(() => read(r.one.body as Body, false)).toThrow('Invalid transaction.');
  });

  const events = r.l.txs.map(t => event(c, t.txId, t.unsigned));
  const history = (n: number, last: Event) => [...events.slice(0, n), last];
  it.each<[string, () => Event[]]>([
    [
      'Ambiguous transaction lineage.',
      () => history(2, { ...events[2], refs: [events[0].ref, events[1].ref] }),
    ],
    [
      'Ambiguous pledge.',
      () =>
        history(2, {
          ...events[2],
          state: {
            ...events[2].state,
            credits: events[2].state.credits.map((x, i) => (i ? x : { ...x, amount: half + 1n })),
          },
        }),
    ],
    [
      'Missing dedicated payout.',
      () => {
        const body = changed(r.claim, (_, o) => {
          o[1] = [bytes(addr(1)), half, bytes('11'.repeat(32))];
        });
        return history(5, read(body));
      },
    ],
    [
      'Invalid payout layout.',
      () => history(5, read(changed(r.claim, (_, o) => o.push([bytes(addr(9)), 5000000n])))),
    ],
    [
      'Inconsistent confirmed campaign accounting.',
      () => history(2, { ...events[2], state: { ...events[2].state, integrity: 'ab'.repeat(32) } }),
    ],
  ])('%s', (reason, make) => {
    expect(reconcile(c, events, events[5].ref)).toHaveLength(6);
    const list = make();
    expect(() => reconcile(c, list, list[list.length - 1].ref)).toThrow(reason);
  });
});

describe('chain source guards', () => {
  const source = () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, half));
    return l;
  };
  const alter =
    (api: Koios, path: string, fn: (rows: Record<string, unknown>[]) => unknown): Koios =>
    async (p, body) => {
      const rows = await api(p, body);
      return p.startsWith(path) ? fn(structuredClone(rows) as Record<string, unknown>[]) : rows;
    };
  it.each<[string, string, (rows: Record<string, unknown>[]) => unknown]>([
    ['Inconsistent epoch data.', 'epoch_params', ([x]) => [{ ...x, epoch_no: s.epoch + 1 }]],
    ['Current script mismatch.', 'asset_utxos', ([x]) => [{ ...x, is_spent: true }]],
    [
      'UTxO value mismatch.',
      'asset_utxos',
      ([x]) => [{ ...x, value: String(Number(x.value) + 1) }],
    ],
    [
      'Unexpected indexed transaction.',
      'tx_cbor',
      ([x, ...rest]) => [{ ...x, tx_hash: 'ee'.repeat(32) }, ...rest],
    ],
    [
      'History exceeds hosted limit.',
      'asset_txs',
      () => Array.from({ length: 1000 }, () => ({ tx_hash: 'ee'.repeat(32) })),
    ],
  ])('%s', async (reason, path, fn) => {
    const { api } = source();
    expect((await readChain(c, api)).history).toHaveLength(2);
    await expect(readChain(c, alter(api, path, fn))).rejects.toThrow(reason);
  });
  it('reads the head from a consistent source', async () => {
    expect((await head(source().api)).slot).toBe(slot);
  });
});

describe('published view guards', () => {
  it('refuses a view whose parts disagree', async () => {
    const { l, submit } = round();
    at(readySlot);
    const closed = await readChain(c, l.api);
    expect(verifyView(c, closed).credits).toHaveLength(1);
    const refuse = (reason: string, fn: (v: typeof closed) => void) => {
      const v = structuredClone(closed);
      fn(v);
      expect(() => verifyView(c, v)).toThrow(reason);
    };
    const step = (v: typeof closed) => v.history.findIndex(x => x.hash === submit.txId);
    refuse('Expected exactly one confirmed submission.', v => {
      v.history[0].stage = 'Submitted';
    });
    refuse('Confirmed proposal does not match the published campaign.', v => {
      v.history[step(v)].fee = '1';
    });
    refuse('Invalid transaction history.', v => {
      v.history[1].ref = `${'ab'.repeat(32)}#0`;
    });
    refuse('Invalid credit.', v => {
      v.history[1].credited[0].amount = '1';
    });
    refuse('Invalid repayment.', v => {
      v.history[v.history.length - 1].paid[0].amount = '1';
    });
    refuse('Inconsistent chain tip.', v => {
      v.slot += 1;
    });
    await expect(readPublication('other', null)).rejects.toThrow('Invalid campaign identifier.');
  });
});

describe('opening guards', () => {
  const cutoff = (n: number) => new Date(preprodMs(n)).toISOString().slice(0, 16);
  const fields: FormFields = {
    title: 'T',
    abstract: 'A',
    motivation: 'M',
    rationale: 'R',
    references: [],
    surveyRef: '',
    signAsAuthor: false,
    authorName: '',
  };
  const hash = digest(new TextEncoder().encode(metadata));
  const replies = {
    wallet: { verified: true },
    prepare: { bodyHash: 'ab'.repeat(32) },
    metadata: { anchorHash: hash, anchorUrl: url },
    head: { metadata, params, slot, url, fundingPaused: false },
    evaluate: {},
  };
  const open = (
    diff: Partial<Record<keyof typeof replies, object>> = {},
    form: Partial<FormFields> = {},
    until = cutoff(cutoffSlot),
  ) => {
    vi.stubGlobal('cardano', bridge().extensions);
    vi.stubGlobal('fetch', async (path: string) => {
      const key = path.split('?')[0].split('/').pop() as keyof typeof replies;
      return Response.json({ ...replies[key], ...diff[key] });
    });
    return openReview('test', { ...fields, ...form }, 'lace', until);
  };
  it('opens with valid answers', async () => {
    expect((await open()).tx.setup).toBe(35000000n);
    expect((await open({}, { signAsAuthor: true, authorName: 'Me' })).c.s.draft).toBe('test');
  });
  it.each<[string, Parameters<typeof open>]>([
    ['Complete the Info Action and author fields first.', [{}, { title: ' ' }]],
    ['Complete the Info Action and author fields first.', [{}, { signAsAuthor: true }]],
    ['Choose a future cutoff.', [{}, {}, cutoff(slot - 600)]],
    ['Cannot verify this wallet on Preprod.', [{ wallet: { verified: false } }]],
    [
      'Expected a Preprod staking key and metadata hash.',
      [{ prepare: { bodyHash: 'ab' } }, { signAsAuthor: true, authorName: 'Me' }],
    ],
    ['Invalid metadata hash.', [{ metadata: { anchorHash: 'ab' } }]],
    ['New funding is paused.', [{ head: { fundingPaused: true } }]],
    [
      'Cutoff must be within this Preprod epoch or the next two.',
      [{}, {}, cutoff(slot + 3 * 432000)],
    ],
    ['The published metadata changed.', [{ head: { url: `${url}a` } }]],
  ])('%s (%#)', async (reason, args) => {
    await expect(open(...args)).rejects.toThrow(reason);
  });
  it('stops at the signature when funding is paused after the review', async () => {
    const review = await open();
    vi.stubGlobal('fetch', async () =>
      Response.json({ txId: review.tx.txId, fundingPaused: true }),
    );
    await expect(sign(review, vi.fn())).rejects.toThrow('New funding is paused.');
  });
});

describe('wallet guards', () => {
  const session = async () => {
    const b = bridge();
    const connected = await connect('lace', b.extensions);
    const tx = build(c, ledger().context(), connected.wallet, { kind: 'create' });
    const witness = CBOR.fromCBORHex(await b.api.signTx(tx.unsigned)) as Body;
    const [pair] = (witness.get(0n) as { value: [Uint8Array, Uint8Array][] }).value;
    return { ...b, connected, tx, pair };
  };
  it('connects only to a supported wallet with a Preprod key address', async () => {
    await expect(connect('lace', {})).rejects.toThrow('Install or unlock the selected wallet.');
    const script = bridge();
    script.api.getChangeAddress.mockResolvedValue(`70${'ab'.repeat(28)}`);
    await expect(connect('lace', script.extensions)).rejects.toThrow(
      'A Preprod payment key address is required.',
    );
    const silent = bridge();
    silent.entry.enable.mockResolvedValue({ ...silent.api, cip142: undefined } as never);
    await expect(connect('lace', silent.extensions)).rejects.toThrow(
      'Wallet did not enable network verification.',
    );
  });
  it('accepts exactly the expected signatures over the previewed body', async () => {
    const { tx, pair } = await session();
    const witness = (...entries: CBOR.CBOR[]) => hex(encode(new Map([[0n, set(entries)]])));
    expect(await withWitnesses(tx, witness(pair))).toContain(hex(pair[1]));
    const [pub, sig] = pair;
    const broken = sig.slice();
    broken[0] ^= 1;
    const cases: [string, Preview, string][] = [
      [
        'Invalid transaction preview.',
        { ...tx, unsigned: raw(tx.body as Body, false) },
        witness(pair),
      ],
      [
        'A payment-key witness set is required.',
        tx,
        hex(
          encode(
            new Map<bigint, CBOR.CBOR>([
              [0n, set([pair])],
              [1n, []],
            ]),
          ),
        ),
      ],
      ['Unexpected or missing payment signatures.', tx, witness(pair, pair)],
      ['Unexpected or missing payment signatures.', tx, witness()],
      ['Invalid witness.', tx, witness([pub])],
      ['The wallet did not sign the preview', tx, witness([pub, broken])],
      [
        'The wallet did not sign the preview',
        { ...tx, requiredKeys: [keyOf(addr(9))] },
        witness(pair),
      ],
      ['Signed body or size changed.', { ...tx, signedSize: 100 }, witness(pair)],
    ];
    for (const [reason, preview, data] of cases)
      await expect(withWitnesses(preview, data)).rejects.toThrow(reason);
  });
  it('refuses an expired preview, an unreadable pending record and a wrong relay answer', async () => {
    const { connected, tx, api } = await session();
    const send = (preview: Preview) =>
      signAndRelay(
        connected,
        c.id,
        preview,
        slot,
        async () => preview.txId,
        window.localStorage,
        vi.fn(),
      );
    await expect(send({ ...tx, ttl: slot })).rejects.toThrow('Transaction expired.');
    window.localStorage.setItem(pendingKey(c.id), '{"txId":"ab","ttl":5}');
    expect(() => getPending(window.localStorage, c.id)).toThrow('Unreadable pending record.');
    window.localStorage.clear();
    expect(api.signTx).toHaveBeenCalledOnce();
    api.submitTx.mockResolvedValue('ab'.repeat(32));
    await expect(send(tx)).rejects.toThrow('Relay confirmation unavailable.');
    expect(getPending(window.localStorage, c.id)?.txId).toBe(tx.txId);
  });
  const relay =
    'Relay confirmation unavailable. Check this transaction on Preprod before retrying.';
  it.each<[string, unknown, string]>([
    [
      'a CIP-30 error',
      { code: 2, info: 'BadInputsUTxO' },
      `${relay} Wallet message: BadInputsUTxO`,
    ],
    ['an Error', new Error('Node offline'), `${relay} Wallet message: Node offline`],
    [
      'hidden characters and line breaks',
      'Refused\n\u202e by\u200b node',
      `${relay} Wallet message: Refused by node`,
    ],
    ['a long text', 'x'.repeat(500), `${relay} Wallet message: ${'x'.repeat(200)}`],
    ['no text', { code: 1 }, relay],
    ['nothing', undefined, relay],
  ])('keeps the lock and quotes the wallet after %s', async (_, thrown, message) => {
    const { connected, tx, api } = await session();
    api.submitTx.mockRejectedValue(thrown);
    const sent = signAndRelay(
      connected,
      c.id,
      tx,
      slot,
      async () => tx.txId,
      window.localStorage,
      vi.fn(),
    );
    const error = await sent.catch((e: Error) => e);
    expect((error as Error).message).toBe(message);
    expect(getPending(window.localStorage, c.id)?.txId).toBe(tx.txId);
  });
});

describe('builder and campaign guards', () => {
  const funded = round().two.next;
  const ctx = (state?: typeof funded, diff: Partial<Context> = {}): Context => ({
    params,
    slot,
    rewards: 0n,
    registered: !!state,
    current: state ? { ref: `${'99'.repeat(32)}#1`, state } : undefined,
    ...diff,
  });
  const create = { kind: 'create' } as const;
  const coin = (diff: object) => ({ ...wallet.collateral, ...diff });
  it.each<[string, () => unknown]>([
    [
      'Invalid chain context.',
      () => build(c, ctx(undefined, { slot: slot + 0.5 }), wallet, create),
    ],
    [
      'Registration or campaign state mismatch.',
      () => build(c, ctx(undefined, { registered: true }), wallet, create),
    ],
    [
      'Invalid fee inputs or collateral.',
      () => build(c, ctx(), { ...wallet, collateral: coin({ ref: wallet.funds.ref }) }, create),
    ],
    [
      'Expected pure ADA fee inputs.',
      () => build(c, ctx(), { ...wallet, collateral: coin({ amount: 0n }) }, create),
    ],
    [
      'Campaign reserve or minimum pledge too small.',
      () =>
        build(
          c,
          ctx(undefined, { params: { ...params, coins_per_utxo_size: '9000' } }),
          wallet,
          create,
        ),
    ],
    ['Invalid budgets', () => build(c, ctx(), wallet, create, [])],
    [
      'Execution budget exceeded.',
      () => build(c, ctx(undefined, { params: { ...params, max_tx_ex_mem: 1 } }), wallet, create),
    ],
    [
      'Insufficient ADA for fees, change or collateral return.',
      () => build(c, ctx(), { ...wallet, funds: { ...wallet.funds, amount: 35000000n } }, create),
    ],
    [
      'Change or collateral return below minimum ADA.',
      () => build(c, ctx(), { ...wallet, funds: { ...wallet.funds, amount: 35700000n } }, create),
    ],
    ['Incomplete evaluation.', () => verifyEvaluation(build(c, ctx(), wallet, create), [])],
    [
      'Script purpose or execution budget mismatch.',
      () =>
        verifyEvaluation(build(c, ctx(), wallet, create), [
          { tag: 'mint', index: 0, mem: 99000000, steps: 1 },
        ]),
    ],
    ['Invalid output reference', () => reference(`${'ab'.repeat(32)}#65536`)],
    ['Invalid campaign version or amounts', () => instantiate({ ...s, target: '1' })],
    ['Choose a testnet key address.', () => creditData({ address: `70${c.id}`, amount: half })],
    ['Missing campaign datum', () => readDatum(bytes('01'), s)],
    [
      'Unknown campaign state',
      () => readDatum(encode(asData(constr(0, constr(9), [], 0n, bytes('')))), s),
    ],
    [
      'Invalid credit',
      () => readDatum(encode(asData(constr(0, constr(0), [1n], 0n, bytes('')))), s),
    ],
    [
      'Invalid credit value',
      () =>
        readDatum(
          encode(
            asData(
              constr(
                0,
                constr(0),
                [creditData({ address: addr(1), amount: 1999999n })],
                0n,
                bytes(''),
              ),
            ),
          ),
          s,
        ),
    ],
    [
      'Campaign already opened or past cutoff',
      () => transition(s, funded, create, preprodMs(slot), 0n),
    ],
  ])('%s', (reason, fn) => {
    expect(build(c, ctx(), wallet, create).next).toEqual(initial());
    expect(fn).toThrow(reason);
  });
});
