// @vitest-environment happy-dom
import { Storage } from 'happy-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bytesToHex as hex, hexToBytes as bytes } from '../crypto/hex.js';
import { c, ledger, slot } from './__tests__/example.js';
import { bridge } from './__tests__/wallet.js';
import { build } from './builder.js';
import { campaign, encode, preprodMs, reference } from './campaign.js';
import { connect, type Session, signAndRelay } from './wallet.js';

// These tests compile the script several times. Allow for a busy machine.
vi.setConfig({ testTimeout: 60_000 });
beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage());
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('locks a second opening from the same wallet output until the first has expired', async () => {
  const { extensions, api } = bridge();
  const session = await connect('lace', extensions);
  const open = (nonce: string, at = slot) => {
    const next = campaign({ ...c.s, nonce });
    const context = { ...ledger().context(), slot: at };
    const tx = build(next, context, session.wallet, { kind: 'create' });
    const send = () =>
      signAndRelay(session, next.id, tx, at, async () => tx.txId, window.localStorage, vi.fn());
    return { id: next.id, tx, send };
  };
  api.submitTx.mockRejectedValue(new Error('Account already registered'));
  const first = open('11'.repeat(16));
  await expect(first.send()).rejects.toThrow('Relay confirmation unavailable.');
  const second = open('22'.repeat(16));
  expect(second.id).not.toBe(first.id);
  await expect(second.send()).rejects.toThrow('An earlier opening is still pending.');
  expect(api.signTx).toHaveBeenCalledOnce();
  vi.mocked(Date.now).mockReturnValue(preprodMs(first.tx.ttl));
  const third = open('33'.repeat(16), first.tx.ttl);
  await expect(third.send()).rejects.toThrow('Relay confirmation unavailable.');
  expect(api.signTx).toHaveBeenCalledTimes(2);
});

// A wallet may offer another output for the retry, for example when it hides
// the output its own pending transaction spends. Both openings could confirm.
function wallet() {
  const b = bridge();
  const open = (session: Session, nonce: string, at = slot) => {
    const next = campaign({ ...c.s, seed: session.wallet.funds.ref, nonce });
    const context = { ...ledger().context(), slot: at };
    const tx = build(next, context, session.wallet, { kind: 'create' });
    const send = () =>
      signAndRelay(session, next.id, tx, at, async () => tx.txId, window.localStorage, vi.fn());
    return { id: next.id, tx, send };
  };
  const moveFunds = async () => {
    const [, collateral] = (await b.api.getUtxos())!;
    const other = [reference(`${'34'.repeat(32)}#1`), [bytes(b.payment), 9_000_000_000n]];
    b.api.getUtxos.mockResolvedValue([hex(encode(other)), collateral]);
    return connect('lace', b.extensions);
  };
  return { ...b, open, moveFunds };
}
it('locks a second opening from another wallet output while the first is valid', async () => {
  const w = wallet();
  w.api.submitTx.mockRejectedValueOnce(new Error('timeout'));
  const first = w.open(await connect('lace', w.extensions), '11'.repeat(16));
  await expect(first.send()).rejects.toThrow('Relay confirmation unavailable.');
  const moved = await w.moveFunds();
  expect(moved.wallet.funds.ref).not.toBe(c.s.seed);
  const second = w.open(moved, '22'.repeat(16));
  await expect(second.send()).rejects.toThrow(
    'An earlier opening is still pending. Wait a few minutes before retrying.',
  );
  expect(w.api.signTx).toHaveBeenCalledOnce();
});
it('ends the opening lock by the chain slot, not by a fast device clock', async () => {
  // assertFresh() accepts a device clock up to 180 s ahead of the chain.
  const fast = 179_000;
  const w = wallet();
  vi.mocked(Date.now).mockReturnValue(preprodMs(slot) + fast);
  w.api.submitTx.mockRejectedValueOnce(new Error('timeout'));
  const first = w.open(await connect('lace', w.extensions), '11'.repeat(16));
  await expect(first.send()).rejects.toThrow('Relay confirmation unavailable.');
  expect(first.tx.ttl).toBe(slot + 300);
  const moved = await w.moveFunds();
  // 125 s later on chain the first opening is still valid.
  vi.mocked(Date.now).mockReturnValue(preprodMs(slot + 125) + fast);
  await expect(w.open(moved, '22'.repeat(16), slot + 125).send()).rejects.toThrow(
    'An earlier opening is still pending. Wait a few minutes before retrying.',
  );
  vi.mocked(Date.now).mockReturnValue(preprodMs(first.tx.ttl) + fast - 60_000);
  await w.open(moved, '33'.repeat(16), first.tx.ttl).send();
  expect(w.api.signTx).toHaveBeenCalledTimes(2);
});
