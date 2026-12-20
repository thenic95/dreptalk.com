import snapshot from '../../../../cosponsor/evidence/preprod.json';
import { build, paramsSchema, type Context, type Preview } from '../builder.js';
import { epochStart, locked, type Action } from '../campaign.js';
import { freeze, type Koios } from '../chain.js';

export const params = paramsSchema.parse(snapshot[0]);
export const slot = epochStart(params.epoch_no) + 1000;
export const cutoffSlot = slot + 600;
export const metadata = JSON.stringify({
  body: {
    title: 'Test Info Action',
    abstract: 'Frozen copy',
    motivation: 'Test the lifecycle',
    rationale: 'Verify returns',
    references: [{ '@type': 'Other', label: 'Draft', uri: 'https://preprod.dreptalk.com/t/test/' }],
  },
});
export const url = 'ipfs://bafkreidgbez3gpkh3ybzs4pwiecbpu2zn4ofaymeeys2akp42zgn4wzcc4';
export const seed = `${'12'.repeat(32)}#0`;
export const c = freeze(params, seed, 'test', url, metadata, cutoffSlot);
export const s = c.s;
export const addr = (i: number) =>
  `00${i.toString(16).padStart(2, '0').repeat(28)}${'88'.repeat(28)}`;
export const wallet = {
  funds: { ref: s.seed, address: addr(1), amount: 10000000000n },
  collateral: { ref: `${'ef'.repeat(32)}#0`, address: addr(1), amount: 10000000n },
  change: addr(1),
};
export const pledge = (i: number, n: bigint): Action => ({
  kind: 'pledge',
  credit: { address: addr(i), amount: n },
});
export const target = BigInt(s.target);
export const readySlot = epochStart(s.epoch + s.lifetime + 2);

export function ledger() {
  const txs: Preview[] = [];
  const h = { slot, rewards: 0n };
  function context(): Context {
    const tx = txs.at(-1);
    return {
      params: { ...params, epoch_no: h.slot >= readySlot ? s.epoch + s.lifetime + 2 : s.epoch },
      registered: !!tx,
      ...h,
      current: tx ? { ref: `${tx.txId}#0`, state: tx.next } : undefined,
    };
  }
  function next(action: Action) {
    const funds = txs.length ? { ...wallet.funds, ref: `${txs.at(-1)!.txId}#1` } : wallet.funds;
    const tx = build(c, context(), { ...wallet, funds }, action);
    txs.push(tx);
    return tx;
  }
  const api: Koios = async (path, body) => {
    const tx = txs.at(-1);
    if (path === 'tip')
      return [
        {
          block_height: 123,
          hash: '55'.repeat(32),
          abs_slot: h.slot,
          epoch_no: context().params.epoch_no,
        },
      ];
    if (path === 'epoch_params?limit=1') return [context().params];
    if (path === 'asset_utxos')
      return tx
        ? [
            {
              address: c.address,
              tx_hash: tx.txId,
              tx_index: 0,
              is_spent: false,
              value: String(locked(s, tx.next)),
            },
          ]
        : [];
    if (path === 'account_info')
      return [
        { stake_address: c.reward, status: 'registered', rewards_available: String(h.rewards) },
      ];
    if (path.startsWith('asset_txs?')) return txs.map(x => ({ tx_hash: x.txId })).reverse();
    if (path === 'tx_cbor')
      return txs
        .filter(x => (body as { _tx_hashes: string[] })._tx_hashes.includes(x.txId))
        .map(x => ({ tx_hash: x.txId, cbor: x.unsigned }));
    throw Error(`Unexpected request ${path}`);
  };
  return { api, h, txs, next, context };
}
