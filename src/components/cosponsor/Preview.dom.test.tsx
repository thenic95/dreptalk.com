// @vitest-environment happy-dom
// Every value shown in the signing step is compared with the unsigned
// transaction that the wallet double receives, decoded here with an
// independent CBOR reader (cborg), hash (@noble/hashes) and bech32 coder
// (@scure/base). The summary and history are compared with the fixture ledger.
import { Storage } from 'happy-dom';
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { decodeFirst, decode } from 'cborg';
import { blake2b } from '@noble/hashes/blake2.js';
import { bech32 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridge } from '@/lib/cosponsor/__tests__/wallet.js';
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
} from '@/lib/cosponsor/__tests__/example.js';
import { readChain, type Koios } from '@/lib/cosponsor/chain.js';
import { stateOutput } from '@/lib/cosponsor/builder.js';
import { encode, type State } from '@/lib/cosponsor/campaign.js';
import { amount, epochStart, keyOf, locked, preprodMs } from '@/lib/cosponsor/campaign.js';
import { build } from '@/lib/cosponsor/builder.js';
import Campaign from './Campaign.js';
import Open from './Open.js';

// The preview is built in the page. Allow for a busy machine.
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 60_000 });

// ---------- independent readers ----------
const tags: ((d: () => unknown) => unknown)[] = [];
tags[258] = d => d();
tags[24] = d => ({ embedded: d() });
for (let i = 121; i <= 127; i++) tags[i] = d => ({ constr: i - 121, fields: d() });
const opts = { useMaps: true, tags, allowIndefinite: true } as never;
const fromHex = (h: string) => Uint8Array.from(h.match(/../g)!.map(x => parseInt(x, 16)));
const toHex = (b: Uint8Array) => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const big = (x: unknown) => BigInt(x as number);
type Body = Map<number, unknown>;
function readTx(raw: string) {
  const bytes = fromHex(raw);
  expect(bytes[0]).toBe(0x84);
  const [body, rest] = decodeFirst(bytes.subarray(1), opts) as unknown as [Body, Uint8Array];
  const bodyBytes = bytes.subarray(1, bytes.length - rest.length);
  return { body, txId: toHex(blake2b(bodyBytes, { dkLen: 32 })) };
}
const fmt = (n: bigint) => {
  const s = n.toString().padStart(7, '0');
  const f = s.slice(-6).replace(/0+$/, '');
  return `${BigInt(s.slice(0, -6))}${f ? `.${f}` : ''} tADA`;
};
const bech = (raw: Uint8Array | string) =>
  bech32.encode('addr_test', bech32.toWords(typeof raw === 'string' ? fromHex(raw) : raw), 1023);
// Preprod: system start 2022-06-01T00:00:00Z, 4 Byron epochs of 21,600
// 20-second slots, then one-second slots.
const slotTime = (n: bigint | number) => {
  const d = new Date(Date.UTC(2022, 5, 1) + 4 * 21600 * 20 * 1000 + (Number(n) - 86400) * 1000);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} UTC`;
};
const outAmount = (o: unknown): bigint => {
  const v = o instanceof Map ? o.get(1) : (o as unknown[])[1];
  return Array.isArray(v) ? big(v[0]) : big(v);
};
const outAddress = (o: unknown) =>
  (o instanceof Map ? o.get(0) : (o as unknown[])[0]) as Uint8Array;

// ---------- page helpers ----------
const click = (text: string) => fireEvent.click(screen.getByRole('button', { name: text }));
function rows() {
  const region = screen.getByRole('region', { name: 'Transaction preview' });
  const out: Record<string, string[]> = {};
  for (const dt of within(region).getAllByText(/.*/, { selector: 'dt' })) {
    out[dt.textContent!] ??= [];
    out[dt.textContent!].push(dt.nextElementSibling!.textContent!);
  }
  return out;
}
beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage());
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(l: ReturnType<typeof ledger>, at = slot, api: Koios = l.api) {
  l.h.slot = at;
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(at));
  const w = bridge();
  vi.stubGlobal('cardano', w.extensions);
  const view = await readChain(c, api);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/cosponsor/evaluate')
      return Response.json({ txId: JSON.parse(String(init!.body)).txId });
    return Response.json({ snapshot: s, metadata, view, stale: false });
  });
  render(<Campaign id={c.id} paused={false} />);
  await screen.findByText('Refresh from chain');
  return { ...w, view };
}
async function signShown(api: ReturnType<typeof bridge>['api']) {
  fireEvent.click(screen.getByRole('checkbox'));
  click('Sign with wallet');
  await waitFor(() => expect(api.signTx).toHaveBeenCalledTimes(1));
  return api.signTx.mock.calls[0][0] as string;
}
// The wallet double: funds 10,000 tADA at ref s.seed, collateral 10 tADA.
const FUNDS = 10_000_000_000n;
const COLLATERAL = 10_000_000n;

// Checks shared by every action: fee, validity, ID, collateral and change.
function common(shown: Record<string, string[]>, raw: string, payment: string, change_ = payment) {
  const { body, txId } = readTx(raw);
  const fee = big(body.get(2));
  const outs = body.get(1) as unknown[];
  const change = outs.at(-1)!;
  expect(shown['Network fee']).toEqual([fmt(fee)]);
  expect(shown['Valid until']).toEqual([slotTime(big(body.get(3)))]);
  expect(shown['Transaction ID']).toEqual([txId]);
  expect(toHex(outAddress(change))).toBe(change_);
  expect(shown['Change on success']).toEqual([`${fmt(outAmount(change))} to ${bech(change_)}`]);
  const loss = big(body.get(17));
  const back = outAmount(body.get(16));
  expect(back + loss).toBe(COLLATERAL);
  expect(shown.Collateral).toEqual([
    `${fmt(COLLATERAL)} reserved, ${fmt(loss)} at risk if script validation fails`,
  ]);
  expect(shown['Wallet spend']).toEqual([`${fmt(FUNDS - outAmount(change))} on success`]);
  expect(shown['Campaign target']).toEqual([fmt(target)]);
  expect(shown.Wallet).toEqual(['eternl']);
  return { body, outs, fee };
}

describe('Every value in the signing step matches the bytes sent to the wallet', () => {
  it('pledge', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    const before = locked(s, l.txs.at(-1)!.next);
    const { api, payment } = await mount(l);
    // A change address that differs from the funded (payout) address.
    api.getChangeAddress.mockResolvedValue(addr(5));
    fireEvent.change(screen.getByLabelText('Pledge in test ADA'), {
      target: { value: '130.000001' },
    });
    click('Review pledge');
    await screen.findByText('Principal locked');
    const shown = rows();
    const shownCbor = [
      ...screen.getByRole('region', { name: 'Transaction preview' }).querySelectorAll('pre'),
    ].map(x => x.textContent);
    const raw = await signShown(api);
    const { body, outs } = common(shown, raw, payment, addr(5));
    const principal = outAmount(outs[0]) - before;
    expect(principal).toBe(130_000_001n);
    expect(shown['Principal locked']).toEqual([fmt(principal)]);
    // The payout recorded in the new inline datum and the required signer.
    const datum = (
      (outs[0] as Map<number, unknown>).get(2) as [number, { embedded: Uint8Array }]
    )[1].embedded;
    const state = decode(datum, opts) as { fields: unknown[] };
    const [credit] = state.fields[1] as { fields: [Uint8Array, Uint8Array, number] }[];
    const recorded = `00${toHex(credit.fields[0])}${toHex(credit.fields[1])}`;
    expect(recorded).toBe(payment);
    expect(big(credit.fields[2])).toBe(principal);
    expect((body.get(14) as Uint8Array[]).map(toHex)).toEqual([keyOf(payment)]);
    expect(shown['Fixed payout']).toEqual([bech(recorded)]);
    expect(state.fields[1]).toHaveLength(1);
    expect(shown['Payout key']).toEqual(['New payout key: slot 1 of 8']);
    expect(shown['Earliest collection']).toEqual([
      `${slotTime(readySlot)} if the action is submitted`,
    ]);
    expect(shown['Minimum ADA top-up']).toEqual([
      '0 tADA extra, including 0 tADA permanently locked',
    ]);
    expect(shownCbor[1]).toBe(raw);
    expect(JSON.parse(shownCbor[0]!).funds.amount).toBe(String(FUNDS));
    expect(Object.keys(shown)).toEqual([
      'Wallet',
      'Campaign target',
      'Principal locked',
      'Fixed payout',
      'Payout key',
      'Earliest collection',
      'Network fee',
      'Minimum ADA top-up',
      'Wallet spend',
      'Collateral',
      'Change on success',
      'Valid until',
      'Sign within',
      'Transaction ID',
    ]);
  });

  it('pledge from an address that already has a credit', async () => {
    const l = ledger();
    const { payment: own } = bridge();
    l.next({ kind: 'create' });
    l.next(pledge(1, amount('200')));
    l.next({ kind: 'pledge', credit: { address: own, amount: amount('150') } });
    const { api, payment } = await mount(l);
    expect(payment).toBe(own);
    fireEvent.change(screen.getByLabelText('Pledge in test ADA'), { target: { value: '20.5' } });
    click('Review pledge');
    await screen.findByText('Principal locked');
    const shown = rows();
    const { outs } = common(shown, await signShown(api), payment);
    const datum = (
      (outs[0] as Map<number, unknown>).get(2) as [number, { embedded: Uint8Array }]
    )[1].embedded;
    const credits = (decode(datum, opts) as { fields: unknown[] }).fields[1] as {
      fields: [Uint8Array, Uint8Array, number][];
    }[];
    expect(credits).toHaveLength(2);
    const total = big(credits[1].fields[2]);
    expect(total).toBe(170_500_000n);
    expect(shown['Principal locked']).toEqual(['20.5 tADA']);
    expect(shown['Payout key']).toEqual([`Top-up: new total ${fmt(total)}`]);
  });

  it('submit', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, amount('130.000001')));
    l.next(pledge(2, amount('869.999999')));
    const { api, payment } = await mount(l);
    click('Review submission');
    await screen.findByRole('region', { name: 'Transaction preview' });
    const shown = rows();
    const raw = await signShown(api);
    const { body, outs } = common(shown, raw, payment);
    const [[deposit, account, action, [anchorUrl, anchorHash]]] = body.get(20) as [
      [number, Uint8Array, unknown, [string, Uint8Array]],
    ];
    expect(big(deposit)).toBe(target);
    // The Proposal panel shows the same return account, anchor and hash.
    const panel = screen.getByText('Deposit return').closest('dl')!;
    const dd = (t: string) => within(panel).getByText(t).nextElementSibling!.textContent;
    expect(dd('Deposit return')).toBe(bech32.encode('stake_test', bech32.toWords(account), 1023));
    expect(panel.textContent).toContain(
      'Do not use it for other proposals or send ADA to it. Such ADA stays locked.',
    );
    expect(dd('Anchor')).toBe(anchorUrl);
    expect(dd('Metadata hash')).toBe(toHex(anchorHash));
    expect(action).toEqual([6]);
    const witness = decodeFirst(fromHex(raw).subarray(1), opts)[1];
    const [script] = (decodeFirst(witness, opts)[0] as unknown as Map<number, unknown>).get(
      7,
    ) as Uint8Array[];
    const scriptHash = toHex(blake2b(Uint8Array.from([3, ...script]), { dkLen: 28 }));
    expect(dd('Campaign script')).toBe(scriptHash);
    const serialized = screen
      .getByText('Serialized proposal and frozen configuration')
      .closest('details')!
      .querySelectorAll('pre');
    expect(raw).toContain(serialized[0].textContent!);
    expect(JSON.parse(serialized[1].textContent!)).toEqual(s);
    expect(outAmount(outs[0])).toBe(BigInt(s.reserve));
    expect(shown['Minimum ADA top-up']).toEqual([
      '0 tADA extra, including 0 tADA permanently locked',
    ]);
  });

  it('collect-return', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, amount('130.000001')));
    l.next(pledge(2, amount('869.999999')));
    l.next({ kind: 'submit' });
    l.h.rewards = target + 5_000_000n;
    const { api, payment } = await mount(l, readySlot);
    await screen.findByText(/Return credited/);
    click('Review collection');
    await screen.findByRole('region', { name: 'Transaction preview' });
    const shown = rows();
    const raw = await signShown(api);
    const { body, outs } = common(shown, raw, payment);
    const withdrawals = body.get(5) as Map<Uint8Array, number>;
    const [[acct, value]] = [...withdrawals];
    expect(toHex(acct)).toBe(`f0${c.id}`);
    expect(big(value)).toBe(target + 5_000_000n);
    // The state output keeps the whole withdrawal, including 5 tADA excess.
    expect(outAmount(outs[0])).toBe(BigInt(s.reserve) + target + 5_000_000n);
    expect(shown.Collected).toEqual([
      `${fmt(big(value))}, of which ${fmt(big(value) - target)} stays locked`,
    ]);
  });

  for (const kind of ['claim', 'refund'] as const)
    it(kind, async () => {
      const l = ledger();
      l.next({ kind: 'create' });
      l.next(pledge(1, amount('130.000001')));
      l.next(pledge(2, amount('869.999999')));
      let at = cutoffSlot;
      if (kind === 'claim') {
        l.next({ kind: 'submit' });
        l.h.slot = readySlot;
        l.h.rewards = target;
        l.next({ kind: 'collect-return' });
        l.h.rewards = 0n;
        at = readySlot;
      }
      const before = locked(s, l.txs.at(-1)!.next);
      const { api, payment } = await mount(l, at);
      fireEvent.click(screen.getAllByRole('button', { name: `Review ${kind}` })[0]);
      await screen.findByRole('region', { name: 'Transaction preview' });
      const shown = rows();
      const raw = await signShown(api);
      const { outs } = common(shown, raw, payment);
      expect(outs).toHaveLength(3);
      expect(toHex(outAddress(outs[1]))).toBe(addr(1));
      expect(outAmount(outs[1])).toBe(130_000_001n);
      expect(shown['Payment from pool']).toEqual([
        `${fmt(outAmount(outs[1]))} to ${bech(addr(1))}`,
      ]);
      expect(before - outAmount(outs[0])).toBe(130_000_001n);
      expect(shown['Minimum ADA top-up']).toEqual([
        '0 tADA extra, including 0 tADA permanently locked',
      ]);
    });

  it('create (opening review)', async () => {
    const w = bridge();
    vi.stubGlobal('cardano', w.extensions);
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path.endsWith('/wallet')) return Response.json({ verified: true });
      if (path.endsWith('/metadata'))
        return Response.json({ anchorHash: s.anchorHash, anchorUrl: url });
      if (path === '/api/cosponsor/evaluate')
        return Response.json({ txId: JSON.parse(String(init!.body)).txId });
      return Response.json({ params, slot, metadata, url });
    });
    const fields = {
      ...JSON.parse(metadata).body,
      signAsAuthor: false,
      authorName: '',
      surveyRef: '',
    };
    render(<Open draft="test" fields={fields} epoch={s.epoch} />);
    const cutoff = new Date(preprodMs(cutoffSlot)).toISOString().slice(0, 16);
    fireEvent.change(screen.getByLabelText('Funding and submission cutoff (UTC)'), {
      target: { value: cutoff },
    });
    click('Publish metadata and review');
    await screen.findByText('Permanent reserve');
    const shown = rows();
    // The cutoff the author typed as UTC is the cutoff shown in the terms.
    expect(screen.getByText(/Funding and submission end at/).querySelector('b')!.textContent).toBe(
      `${cutoff.replace('T', ' ')}:00 UTC`,
    );
    expect(screen.getByText(/Choose a time in the current epoch/).textContent).toContain(
      `ending ${slotTime(epochStart(s.epoch + 1))}.`,
    );
    const id = screen.getByText('Campaign script').nextElementSibling!.textContent!;
    const raw = await signShown(w.api);
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Track confirmation' }).getAttribute('href')).toBe(
        `/cosponsor/${id}/`,
      ),
    );
    const { body, outs } = common(shown, raw, w.payment);
    const reserve = outAmount(outs[0]);
    expect(shown['Permanent reserve']).toEqual([`${fmt(reserve)} for the minimum script output`]);
    const [[certType]] = body.get(4) as [[number]];
    expect(certType).toBe(0); // deposit taken from key_deposit
    expect(shown['Stake registration']).toEqual([
      `${fmt(BigInt(params.key_deposit))} locked permanently`,
    ]);
    expect(shown['Wallet spend']).toEqual([
      `${fmt(big(body.get(2)) + reserve + BigInt(params.key_deposit))} on success`,
    ]);
  });
});

describe('Campaign summary, history and receipts after one claim', () => {
  it('shows amounts, dates and statuses that match the ledger', async () => {
    const l = ledger();
    const open = l.next({ kind: 'create' });
    const p1 = l.next(pledge(1, amount('128')));
    const p1b = l.next(pledge(1, amount('2.000001')));
    const p2 = l.next(pledge(2, amount('869.999999')));
    const sub = l.next({ kind: 'submit' });
    l.h.slot = readySlot;
    l.h.rewards = target + 5_000_000n;
    const col = l.next({ kind: 'collect-return' });
    l.h.rewards = 0n;
    const claim = l.next({ kind: 'claim', keys: [keyOf(addr(1))] });
    await mount(l, readySlot);
    const summary = screen.getByText('CoSponsor deposit').closest('section')!;
    expect(within(summary).getByText('Claimable')).toBeTruthy();
    expect(summary.querySelector('.cs-value')!.textContent).toBe('1000 tADA of 1000 tADA credited');
    expect(within(summary).getByText(/outstanding$/).textContent).toBe(
      '869.999999 tADA outstanding',
    );
    expect(within(summary).getByText(/repaid$/).textContent).toBe('130.000001 tADA repaid');
    expect((summary.querySelector('progress') as HTMLProgressElement).getAttribute('value')).toBe(
      '10000',
    );
    expect(within(summary).getByText(/close at/).textContent).toBe(
      `Funding and submission close at ${slotTime(cutoffSlot)} · slot ${cutoffSlot}`,
    );
    expect(within(summary).getByText(/Action ID/).textContent).toBe(
      `Submitted · Action ID ${sub.txId}#0`,
    );
    expect(within(summary).getByText(/Last observed slot/).textContent).toBe(
      `Last observed slot ${readySlot} · epoch ${s.epoch + s.lifetime + 2}`,
    );
    expect(
      within(summary)
        .getByText(/matches the frozen Info Action/)
        .closest('details')!
        .querySelector('pre')!.textContent,
    ).toBe(sub.unsigned);
    expect(screen.getByText(/^Confirmed transactions/).textContent).toBe(
      'Confirmed transactions (7)',
    );
    // Confirmed transactions, in order, with labels and fees from each body.
    const history = screen.getByText(/^Confirmed transactions/).closest('details')!;
    const items = [...history.querySelectorAll('.cs-item')];
    expect(items.map(x => x.querySelector('strong')!.textContent)).toEqual([
      'Opened',
      'Pledged',
      'Pledged',
      'Pledged',
      'Submitted',
      'Collected return',
      'Claimed',
    ]);
    const txs = [open, p1, p1b, p2, sub, col, claim];
    for (const [i, x] of items.entries())
      expect(x.querySelector('p')!.textContent).toBe(
        `${txs[i].txId} · fee ${fmt(big(readTx(txs[i].unsigned).body.get(2)))}`,
      );
    expect(items[5].textContent).toContain(
      `Collected ${fmt(target + 5_000_000n)} from the return account.`,
    );
    expect(within(summary).getByText(/remain locked separately/).textContent).toBe(
      '5 tADA in excess rewards or reserve top-ups remain locked separately.',
    );
    expect(items[6].textContent).toContain(`130.000001 tADA to ${bech(addr(1))}`);
    // Receipts: one per pledge, with the pledge's own amount and status.
    const receipts = screen.getByText('Receipts and recovery').closest('section')!;
    expect(
      [...receipts.querySelectorAll('.cs-item')].map(x => x.querySelectorAll('p')[1].textContent),
    ).toEqual([
      `Confirmed pledge ${p1.txId}`,
      `Confirmed pledge ${p1b.txId}`,
      `Confirmed pledge ${p2.txId}`,
    ]);
    const lines = [...receipts.querySelectorAll('.cs-item')].map(
      x => x.querySelector('p')!.textContent,
    );
    expect(lines).toEqual([
      `128 tADA · Paid${bech(addr(1))}`,
      `2.000001 tADA · Paid${bech(addr(1))}`,
      `869.999999 tADA · Outstanding${bech(addr(2))}`,
    ]);
    const links = [...receipts.querySelectorAll('a')];
    expect(links.map(a => a.getAttribute('download'))).toEqual([
      `cosponsor-${c.id.slice(0, 12)}.json`,
      `cosponsor-${c.id.slice(0, 12)}-${p1.txId.slice(0, 12)}.json`,
      `cosponsor-${c.id.slice(0, 12)}-${p1b.txId.slice(0, 12)}.json`,
      `cosponsor-${c.id.slice(0, 12)}-${p2.txId.slice(0, 12)}.json`,
    ]);
    const second = JSON.parse(decodeURIComponent(links[2].getAttribute('href')!.split(',')[1]));
    expect(second.receipt).toEqual({
      campaignId: c.id,
      address: addr(1),
      amount: '2000001',
      txId: p1b.txId,
    });
    // Terms: earliest collection and the day count.
    expect(screen.getByText(/Collection opens no earlier than/).textContent).toContain(
      `Collection opens no earlier than ${slotTime(readySlot)} and`,
    );
    expect(screen.getByText(/allow approximately/).textContent).toContain(
      `allow approximately ${Math.ceil((readySlot - cutoffSlot) / 86400)} days from cutoff`,
    );
  });
});

describe('Minimum ADA top-up shown in the claim preview', () => {
  it('matches the extra ADA in the state output when the minimum rises after funding', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, amount('130.000001')));
    l.next(pledge(2, amount('869.999999')));
    l.next({ kind: 'submit' });
    l.h.slot = readySlot;
    l.h.rewards = target;
    l.next({ kind: 'collect-return' });
    l.h.rewards = 0n;
    l.next({ kind: 'claim', keys: [keyOf(addr(2))] });
    const before = locked(s, l.txs.at(-1)!.next);
    // Raise coins_per_utxo_size so the closed state after the last claim
    // needs about 1.5 tADA more than its 6 tADA reserve.
    const after: State = { ...l.txs.at(-1)!.next, stage: 'Closed', credits: [] };
    const size = BigInt(encode(stateOutput(c, after)).length + 160);
    const coins = (locked(s, after) + 1_500_000n) / size;
    expect(coins).toBeGreaterThan(20_000n);
    const api: Koios = async (path, body) => {
      const r = (await l.api(path, body)) as Record<string, unknown>[];
      return path.startsWith('epoch_params')
        ? r.map(x => ({ ...x, coins_per_utxo_size: String(coins) }))
        : r;
    };
    const { api: wallet, payment } = await mount(l, readySlot, api);
    fireEvent.click(screen.getAllByRole('button', { name: 'Review claim' })[0]);
    await screen.findByRole('region', { name: 'Transaction preview' });
    const shown = rows();
    const raw = await signShown(wallet);
    const { outs, fee } = common(shown, raw, payment);
    const stateTopUp = outAmount(outs[0]) - (before - 130_000_001n);
    const payoutTopUp = outAmount(outs[1]) - 130_000_001n;
    expect(stateTopUp).toBeGreaterThan(1_000_000n);
    expect(payoutTopUp).toBe(0n);
    expect(shown['Minimum ADA top-up']).toEqual([
      `${fmt(stateTopUp + payoutTopUp)} extra, including ${fmt(stateTopUp)} permanently locked`,
    ]);
    expect(shown['Wallet spend']).toEqual([`${fmt(fee + stateTopUp + payoutTopUp)} on success`]);
  });
});

describe('Minimum ADA top-up on a small payout', () => {
  it('shows the payout top-up separately from the 2 tADA paid from the pool', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, amount('998')));
    l.next(pledge(2, amount('2')));
    l.next({ kind: 'submit' });
    l.h.slot = readySlot;
    l.h.rewards = target;
    l.next({ kind: 'collect-return' });
    l.h.rewards = 0n;
    const before = locked(s, l.txs.at(-1)!.next);
    const api: Koios = async (path, body) => {
      const r = (await l.api(path, body)) as Record<string, unknown>[];
      return path.startsWith('epoch_params')
        ? r.map(x => ({ ...x, coins_per_utxo_size: '10000' }))
        : r;
    };
    const { api: wallet, payment } = await mount(l, readySlot, api);
    fireEvent.click(screen.getAllByRole('button', { name: 'Review claim' })[1]);
    await screen.findByRole('region', { name: 'Transaction preview' });
    const shown = rows();
    const raw = await signShown(wallet);
    const { outs, fee } = common(shown, raw, payment);
    expect(toHex(outAddress(outs[1]))).toBe(addr(2));
    const payoutTopUp = outAmount(outs[1]) - 2_000_000n;
    const stateTopUp = outAmount(outs[0]) - (before - 2_000_000n);
    expect(payoutTopUp).toBeGreaterThan(0n);
    expect(stateTopUp).toBe(0n);
    expect(shown['Payment from pool']).toEqual([`2 tADA to ${bech(addr(2))}`]);
    expect(shown['Minimum ADA top-up']).toEqual([
      `${fmt(payoutTopUp)} extra, including 0 tADA permanently locked`,
    ]);
    expect(shown['Wallet spend']).toEqual([`${fmt(fee + payoutTopUp)} on success`]);
  });
});

describe('Warning when the live parameters differ from the frozen terms', () => {
  it('blocks funding with the documented text, and the same page without the change allows it', async () => {
    for (const changed of [false, true]) {
      const l = ledger();
      l.next({ kind: 'create' });
      const api: Koios = async (path, body) => {
        const r = (await l.api(path, body)) as Record<string, unknown>[];
        return changed && path.startsWith('epoch_params')
          ? r.map(x => ({ ...x, gov_action_deposit: '2000000000' }))
          : r;
      };
      await mount(l, slot, api);
      fireEvent.change(screen.getByLabelText('Pledge in test ADA'), { target: { value: '130' } });
      const button = screen.getByRole('button', { name: 'Review pledge' }) as HTMLButtonElement;
      expect(button.disabled).toBe(changed);
      expect(
        !!screen.queryByText(
          'Protocol parameters or epoch changed. Funding and submission are blocked until refunds open.',
        ),
      ).toBe(changed);
      cleanup();
    }
  });
});

describe('History after a refund that needed a payout top-up', () => {
  it('labels it Refunded and shows the top-up from the payout output', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, amount('998')));
    l.next(pledge(2, amount('2')));
    l.h.slot = cutoffSlot;
    const ctx = l.context();
    const prev = l.txs.at(-1)!;
    const tx = build(
      c,
      { ...ctx, params: { ...ctx.params, coins_per_utxo_size: '10000' } },
      {
        funds: { ref: `${prev.txId}#1`, address: addr(1), amount: 10_000_000_000n },
        collateral: { ref: `${'ef'.repeat(32)}#0`, address: addr(1), amount: 10_000_000n },
        change: addr(1),
      },
      { kind: 'refund', keys: [keyOf(addr(2))] },
    );
    l.txs.push(tx);
    const out = readTx(tx.unsigned).body.get(1) as unknown[];
    const topUp = outAmount(out[1]) - 2_000_000n;
    expect(topUp).toBeGreaterThan(0n);
    await mount(l, cutoffSlot);
    const items = [
      ...screen
        .getByText(/^Confirmed transactions/)
        .closest('details')!
        .querySelectorAll('.cs-item'),
    ];
    const last = items.at(-1)!;
    expect(last.querySelector('strong')!.textContent).toBe('Refunded');
    expect(last.textContent).toContain(
      `Additional output ADA supplied by the fee payer · ${fmt(topUp)}`,
    );
    expect(last.textContent).toContain(`2 tADA to ${bech(addr(2))}`);
  });
});
