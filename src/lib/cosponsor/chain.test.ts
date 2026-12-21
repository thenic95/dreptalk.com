import type { CBOR } from '@evolution-sdk/evolution';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addr,
  c,
  cutoffSlot,
  ledger,
  metadata,
  pledge,
  readySlot,
  s,
  slot,
  target,
  wallet,
} from './__tests__/example.js';
import { keyOf, preprodMs, digest, encode } from './campaign.js';
import {
  assertFresh,
  bundle,
  context,
  event,
  head,
  koios,
  phase,
  readChain,
  reconcile,
  restore,
  verifyCoins,
  type Koios,
} from './chain.js';
import { verifyView, readPublication } from './client.js';
import { encodeBech32 } from '../crypto/bech32.js';
import { hexToBytes as bytes, bytesToHex as hex } from '../crypto/hex.js';

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('T01–T05 confirmed chain projection', () => {
  it('closes empty rounds at the cutoff without suggesting a refund', () => {
    const state = ledger().next({ kind: 'create' }).next;
    expect(phase(s, state, cutoffSlot - 1)).toBe('Funding');
    expect(phase(s, state, cutoffSlot)).toBe('Closed');
  });
  it('finds the unique live output from reversed events, reconciles top-ups and removes rolled-back events', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, 125000000n));
    l.next(pledge(1, 25000000n));
    l.next(pledge(2, target - 150000000n));
    const funded = await readChain(c, l.api);
    expect(verifyView(c, funded).credits[0].amount).toBe(150000000n);
    expect(funded.history.map(x => x.credited[0]?.amount)).toEqual([
      undefined,
      '125000000',
      '25000000',
      '850000000',
    ]);
    expect(phase(s, verifyView(c, funded), slot)).toBe('Funded');
    const tx = l.next({ kind: 'submit' });
    const submitted = await readChain(c, l.api);
    expect(submitted.history.at(-1)?.hash).toBe(tx.txId);
    expect(() => verifyView(c, { ...submitted, submissionCbor: null })).toThrow(/Missing/);
    expect(() => verifyView(c, { ...submitted, submissionCbor: l.txs[1].unsigned })).toThrow(
      /hash/,
    );
    expect(phase(s, verifyView(c, submitted), slot)).toBe('Awaiting ledger return');
    l.txs.pop();
    expect(await readChain(c, l.api)).toEqual(funded);
    l.txs.push(tx);
    l.h.slot = readySlot;
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(readySlot));
    l.h.rewards = target;
    expect(context(c, await readChain(c, l.api)).rewards).toBe(target);
    l.next({ kind: 'collect-return' });
    l.h.rewards = 0n;
    const available = await readChain(c, l.api);
    expect(phase(s, verifyView(c, available), readySlot)).toBe('Claimable');
    l.next({ kind: 'claim', keys: [keyOf(addr(2))] });
    const paid = await readChain(c, l.api);
    expect(paid.history.at(-1)?.paid).toEqual([{ address: addr(2), amount: '850000000' }]);
    expect(verifyView(c, paid).credits).toHaveLength(1);
    l.next({ kind: 'claim', keys: [keyOf(addr(1))] });
    const last = await readChain(c, l.api);
    expect(phase(s, verifyView(c, last), readySlot)).toBe('Closed');
    last.history[2].credited[0].amount = '900000000';
    expect(() => verifyView(c, last)).toThrow();
  });
  it('verifies collection credentials and the actual dedicated payout outputs', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, target));
    l.next({ kind: 'submit' });
    l.h.slot = readySlot;
    l.h.rewards = target;
    const collection = l.next({ kind: 'collect-return' });
    const badCollection = new Map(collection.body).set(
      5n,
      new Map([[bytes(`f0${'ff'.repeat(28)}`), target]]),
    );
    const read = (body: typeof collection.body) =>
      event(c, digest(encode(body)), hex(encode([body, new Map(), true, null])));
    expect(() => read(badCollection)).toThrow(/collection/);
    const prior = l.txs.map(t => event(c, t.txId, t.unsigned));
    const final = l.next({ kind: 'claim', keys: [keyOf(addr(1))] });
    const outputs = final.body.get(1n);
    if (!Array.isArray(outputs)) throw Error('Missing outputs');
    for (const payment of [
      [bytes(addr(2)), target],
      [bytes(addr(1)), target - 1n],
    ]) {
      const changed = read(new Map(final.body).set(1n, [outputs[0], payment, outputs[2]]));
      expect(() => reconcile(c, [...prior, changed], changed.ref)).toThrow(/payout/);
    }
    const valid = read(
      new Map(final.body).set(1n, [
        outputs[0],
        new Map<bigint, bigint | Uint8Array>([
          [0n, bytes(addr(1))],
          [1n, target],
        ]),
        outputs[2],
      ]),
    );
    expect(reconcile(c, [...prior, valid], valid.ref).at(-1)?.state.stage).toBe('Closed');
  });
  it('reads every form of a plain ADA payout that the ledger accepts', async () => {
    const forms: ((address: Uint8Array, amount: bigint) => CBOR.CBOR)[] = [
      (a, n) => [a, [n, new Map()]],
      (a, n) => new Map<bigint, CBOR.CBOR>([[0n, a], [1n, n]]),
      (a, n) => new Map<bigint, CBOR.CBOR>([[0n, a], [1n, [n, new Map()]]]),
    ];
    const token = new Map([[bytes('cd'.repeat(28)), new Map([[bytes('aa'), 1n]])]]);
    for (const form of [...forms, (a: Uint8Array, n: bigint) => [a, [n, token]]]) {
      const l = ledger();
      l.next({ kind: 'create' });
      l.next(pledge(1, 400000000n));
      l.next(pledge(2, target - 400000000n));
      l.next({ kind: 'submit' });
      l.h.slot = readySlot;
      l.h.rewards = target;
      vi.spyOn(Date, 'now').mockReturnValue(preprodMs(readySlot));
      l.next({ kind: 'collect-return' });
      const claim = l.next({ kind: 'claim', keys: [keyOf(addr(1))] });
      const outputs = claim.body.get(1n);
      if (!Array.isArray(outputs)) throw Error('Missing outputs');
      const body = new Map(claim.body).set(1n, [
        outputs[0],
        form(bytes(addr(1)), 400000000n),
        outputs[2],
      ]);
      const unsigned = hex(encode([body, new Map(), true, null]));
      l.txs[l.txs.length - 1] = { ...claim, body, unsigned, txId: digest(encode(body)) };
      if (!forms.includes(form)) {
        await expect(readChain(c, l.api)).rejects.toThrow('Missing dedicated payout.');
        continue;
      }
      expect((await readChain(c, l.api)).history.at(-1)?.paid).toEqual([
        { address: addr(1), amount: '400000000' },
      ]);
      l.next({ kind: 'claim', keys: [keyOf(addr(2))] });
      expect((await readChain(c, l.api)).history.at(-1)?.stage).toBe('Closed');
    }
  });
  it('blocks redirects in the Worker without forwarding credentials', async () => {
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(null, { status: 302, headers: { location: 'https://example.com' } }),
    );
    vi.stubGlobal('fetch', fetch);
    await expect(koios('https://preprod.koios.rest/api/v1')('tip')).rejects.toThrow(/302/);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]?.redirect).toBe('manual');
  });
  it('does not use a pending or failed transaction to infer a pledge', async () => {
    const l = ledger();
    await expect(readChain(c, l.api)).rejects.toThrow();
    const create = l.next({ kind: 'create' });
    const other = l.next(pledge(1, 125000000n));
    const events = [create, other].map(t => event(c, t.txId, t.unsigned));
    for (const broken of [[events[1]], [...events, events[1]], [events[0]]])
      expect(() => reconcile(c, broken, events[1].ref)).toThrow();
    const current = await readChain(c, l.api);
    expect(phase(s, verifyView(c, current), cutoffSlot)).toBe('Refundable');
    const wrong = structuredClone(current);
    wrong.current.datum = '0000';
    expect(() => verifyView(c, wrong)).toThrow();
    expect(() =>
      restore({
        ...bundle(c),
        receipt: {
          address: addr(1),
          campaignId: '11'.repeat(28),
          amount: '125000000',
          txId: other.txId,
        },
      }),
    ).toThrow();
  });
  it('rejects stale, mismatched and unavailable sources', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    const bad =
      (path: string, data: unknown): Koios =>
      (name, b) =>
        name === path ? Promise.resolve(data) : l.api(name, b);
    await expect(readChain(c, bad('account_info', []))).rejects.toThrow();
    await expect(readChain(c, bad('asset_utxos', []))).rejects.toThrow();
    await expect(readChain(c, bad('tx_cbor', []))).rejects.toThrow();
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot + 181));
    await expect(head(l.api)).rejects.toThrow(/stale/);
    expect(() => koios('https://api.koios.rest/api/v1')).toThrow();
  });
  it('names the device clock when the chain time and the clock disagree', () => {
    const wrong =
      'Preprod index is stale, the network is wrong or this device’s clock is off. Check the clock, then refresh.';
    const at = preprodMs(slot);
    expect(() => assertFresh(slot, at - 30_000)).not.toThrow();
    expect(() => assertFresh(slot, at + 180_000)).not.toThrow();
    expect(() => assertFresh(slot, at - 31_000)).toThrow(wrong);
    expect(() => assertFresh(slot, at + 181_000)).toThrow(wrong);
  });
  it('refuses substituted snapshots and incomplete receipt accounting in the browser', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, 125000000n));
    const view = await readChain(c, l.api);
    const reply = (diff: object) =>
      vi.stubGlobal('fetch', async () =>
        Response.json({ view, snapshot: s, metadata, stale: false, ...diff }),
      );
    reply({});
    expect((await readPublication(c.id, null)).state?.credits).toHaveLength(1);
    reply({ metadata: `${metadata} ` });
    await expect(readPublication(c.id, null)).rejects.toThrow(/metadata/);
    reply({ snapshot: { ...s, draft: 'unrelated' } });
    await expect(readPublication(c.id, null)).rejects.toThrow(/script/);
    reply({ view: { ...view, history: view.history.slice(0, 1) } });
    await expect(readPublication(c.id, null)).rejects.toThrow();
  });
  it('checks UTxO ownership, absence of assets and availability on Preprod', async () => {
    const coin = wallet.funds;
    const actual = {
      tx_hash: coin.ref.slice(0, 64),
      tx_index: 0,
      address: encodeBech32('addr_test', bytes(coin.address)),
      value: String(coin.amount),
      datum_hash: null,
      reference_script: null,
      asset_list: [],
      is_spent: false,
    };
    await verifyCoins(async () => [actual], [coin]);
    for (const diff of [
      { is_spent: true },
      { value: '1' },
      { address: 'other' },
      { asset_list: [{}] },
      { reference_script: {} },
      { datum_hash: 'aa' },
    ])
      await expect(verifyCoins(async () => [{ ...actual, ...diff }], [coin])).rejects.toThrow();
  });
});
