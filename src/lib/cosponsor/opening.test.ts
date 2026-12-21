// @vitest-environment happy-dom
import { Storage } from 'happy-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { c, ledger, slot } from './__tests__/example.js';
import { bridge } from './__tests__/wallet.js';
import { build } from './builder.js';
import { campaign, preprodMs } from './campaign.js';
import { connect, signAndRelay } from './wallet.js';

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
