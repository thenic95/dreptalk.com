// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { Storage } from 'happy-dom';
import { build } from './builder.js';
import { pilot } from './gate.js';
import { bridge } from './__tests__/wallet.js';
import { c, addr, cutoffSlot, ledger, pledge, slot } from './__tests__/example.js';
import { encode, keyOf, preprodMs, reference, type Action } from './campaign.js';
import { bytesToHex, hexToBytes } from '../crypto/hex.js';
import {
  connect,
  signAndRelay,
  pendingStatus,
  getPending,
  reconcilePending,
  lockOnce,
  type WalletName,
} from './wallet.js';

beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage());
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const scenario = async (name: WalletName = 'lace') => {
  const { extensions, entry, api } = bridge();
  const session = await connect(name, extensions);
  const tx = build(c, ledger().context(), session.wallet, { kind: 'create' });
  const evaluate = vi.fn(async () => tx.txId);
  const onPending = vi.fn();
  const send = () =>
    signAndRelay(session, c.id, tx, slot, evaluate, window.localStorage, onPending);
  return { entry, api, tx, send, evaluate, onPending };
};
describe('T07 CIP-30 wallet doubles', () => {
  it('only enables the explicit Preprod rehearsal', () => {
    for (const net of ['mainnet', 'preview', undefined])
      expect(pilot(net, { COSPONSOR_PILOT: 'rehearsal' })).toBe(false);
    expect(pilot('preprod', {})).toBe(false);
    expect(pilot('preprod', { COSPONSOR_PILOT: 'rehearsal' })).toBe(true);
  });
  it.each(['eternl', 'lace'] as const)(
    'checks the %s witness, relays one exact transaction and reconciles after reload',
    async name => {
      const { entry, api, tx, send, evaluate, onPending } = await scenario(name);
      const lock = lockOnce();
      await Promise.all([lock(send), lock(send)]);
      expect(entry.enable).toHaveBeenCalledWith({ extensions: [{ cip: 142 }] });
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(api.signTx).toHaveBeenCalledWith(tx.unsigned, true);
      expect(api.submitTx).toHaveBeenCalledTimes(1);
      const stored = getPending(window.localStorage, c.id);
      expect(stored).toEqual({ txId: tx.txId, ttl: tx.ttl });
      expect(onPending).toHaveBeenCalledWith(stored);
      await expect(send()).rejects.toThrow('A previous transaction is still pending.');
      const confirmed = reconcilePending(
        window.localStorage,
        c.id,
        [{ hash: tx.txId }],
        slot + 1,
        false,
      );
      expect(confirmed.pending).toBeNull();
      expect(reconcilePending(window.localStorage, c.id, [], slot + 2, false).pending).toEqual(
        stored,
      );
      expect(reconcilePending(window.localStorage, c.id, [], tx.ttl, true).pending).toEqual(stored);
      expect(reconcilePending(window.localStorage, c.id, [], tx.ttl, false).notice).toContain(
        'expired',
      );
    },
  );
  it('can pay a recovery fee when the only large input must be collateral', async () => {
    const { api, payment, extensions } = bridge();
    const coin = (i: number, amount: bigint) =>
      bytesToHex(encode([reference(`${'ab'.repeat(32)}#${i}`), [hexToBytes(payment), amount]]));
    const collateral = coin(0, 5_000_000n);
    api.getUtxos.mockResolvedValue([collateral, coin(1, 3_000_000n)]);
    const { wallet } = await connect('lace', extensions);
    expect(wallet.collateral.amount).toBe(5_000_000n);
    expect(wallet.funds.amount).toBe(3_000_000n);
    api.getUtxos.mockResolvedValue([collateral, collateral]);
    await expect(connect('lace', extensions)).rejects.toThrow(/two plain ADA/);
  });
  it('fails before a signing prompt on mainnet, Preview or a switched wallet', async () => {
    for (const reason of ['network', 'magic', 'change', 'inputs', 'mismatch', 'cancel']) {
      const { api, send, evaluate } = await scenario();
      if (reason === 'network') api.getNetworkId.mockResolvedValue(1);
      if (reason === 'magic') api.cip142.getNetworkMagic.mockResolvedValue(2);
      if (reason === 'change') api.getChangeAddress.mockResolvedValue(addr(7));
      if (reason === 'inputs') api.getUtxos.mockResolvedValue([]);
      if (reason === 'mismatch') evaluate.mockResolvedValue('ab'.repeat(32));
      if (reason === 'cancel') evaluate.mockRejectedValue(Error('cancelled'));
      await expect(send()).rejects.toThrow();
      expect(api.signTx).not.toHaveBeenCalled();
      expect(api.submitTx).not.toHaveBeenCalled();
      expect(getPending(window.localStorage, c.id)).toBeNull();
    }
  });
  it('refuses unusually high charges before a signing prompt', async () => {
    const { extensions, api } = bridge();
    const session = await connect('lace', extensions);
    const l = ledger();
    const send = (prices: object, action: Action) => {
      const context = l.context();
      const params = { ...context.params, ...prices };
      const tx = build(c, { ...context, params }, session.wallet, action);
      const evaluate = async () => tx.txId;
      return signAndRelay(session, c.id, tx, l.h.slot, evaluate, window.localStorage, vi.fn());
    };
    const create = { kind: 'create' } as const;
    await expect(send({ min_fee_b: 4_000_000 }, create)).rejects.toThrow(/Unusually high/);
    await expect(send({ collateral_percent: 1000 }, create)).rejects.toThrow(/Unusually high/);
    l.next(create);
    l.next(pledge(1, 1000000000n));
    l.h.slot = cutoffSlot;
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(cutoffSlot));
    const refund = { kind: 'refund', keys: [keyOf(addr(1))] } as const;
    await expect(send({ coins_per_utxo_size: '40000' }, { ...refund, keys: [...refund.keys] })).rejects.toThrow(/Unusually high/);
    expect(api.signTx).not.toHaveBeenCalled();
    await send({}, { ...refund, keys: [...refund.keys] });
    expect(api.submitTx).toHaveBeenCalledOnce();
  });
  it('blocks stale previews and malformed or refused signatures', async () => {
    for (const mode of ['cancel', 'invalid', 'switch', 'stale', 'wrong-body']) {
      const { api, send, tx } = await scenario();
      if (mode === 'cancel') api.signTx.mockRejectedValueOnce(Error('User declined'));
      if (mode === 'invalid') api.signTx.mockResolvedValueOnce('a0');
      if (mode === 'switch') api.getNetworkId.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
      if (mode === 'stale') vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot + 181));
      if (mode === 'wrong-body') tx.body.set(15n, 1n);
      await expect(send()).rejects.toThrow();
      expect(api.submitTx).not.toHaveBeenCalled();
      expect(getPending(window.localStorage, c.id)).toBeNull();
      vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
    }
  });
  it('keeps an uncertain relay pending until the matching transaction is found or expired', async () => {
    const { api, tx, send } = await scenario();
    api.submitTx.mockRejectedValueOnce(Error('timeout'));
    await expect(send()).rejects.toThrow(/Relay/);
    const item = getPending(window.localStorage, c.id)!;
    expect(item.txId).toBe(tx.txId);
    expect(pendingStatus(item, [], tx.ttl - 1, false)).toBe('pending');
    expect(pendingStatus(item, [], tx.ttl + 1, true)).toBe('pending');
    expect(pendingStatus(item, [{ hash: tx.txId }], tx.ttl + 1, false)).toBe('confirmed');
    expect(pendingStatus(item, [], tx.ttl, false)).toBe('expired');
    await expect(send()).rejects.toThrow(/pending/);
    expect(api.submitTx).toHaveBeenCalledTimes(1);
  });
});
