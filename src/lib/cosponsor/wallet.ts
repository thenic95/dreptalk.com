import { CBOR, Transaction } from '@evolution-sdk/evolution';
import { bytesToHex as hex, hexToBytes as bytes } from '../crypto/hex.js';
import { blake2b224 } from '../crypto/blake.js';
import { verifyEd25519 } from '../crypto/ed25519.js';
import { ADDRESS, HASH, REF, check, digest, encode, keyOf, preprodMs } from './campaign.js';
import { checkCosts, set, type Coin, type WalletInputs, type Preview } from './builder.js';
import { assertFresh, json } from './chain.js';

export const wallets = ['eternl', 'lace'] as const;
export type WalletName = (typeof wallets)[number];
export interface Bridge {
  getNetworkId(): Promise<number>;
  cip142?: { getNetworkMagic(): Promise<number> };
  getUtxos(): Promise<string[] | null>;
  getChangeAddress(): Promise<string>;
  getRewardAddresses(): Promise<string[]>;
  signData(address: string, hash: string): Promise<{ key: string; signature: string }>;
  signTx(tx: string, partial: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
}
interface Extension {
  supportedExtensions?: { cip: number }[];
  enable(opts?: { extensions: { cip: number }[] }): Promise<Bridge>;
}
export type Session = { api: Bridge; wallet: WalletInputs; name: WalletName };

export function coin(raw: string): Coin | null {
  const pair = CBOR.fromCBORHex(raw);
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const [ref, out] = pair;
  if (
    !Array.isArray(ref) ||
    !(ref[0] instanceof Uint8Array) ||
    ref[0].length !== 32 ||
    typeof ref[1] !== 'bigint' ||
    ref[1] < 0n ||
    ref[1] > 65535n
  )
    return null;
  const fields =
    Array.isArray(out) && out.length === 2
      ? out
      : out instanceof Map && out.size === 2
        ? [out.get(0n), out.get(1n)]
        : [];
  const [address, amount] = fields;
  if (
    !(address instanceof Uint8Array) ||
    !ADDRESS.test(hex(address)) ||
    typeof amount !== 'bigint' ||
    amount <= 0n
  )
    return null;
  return { ref: `${hex(ref[0])}#${ref[1]}`, address: hex(address), amount };
}
async function inspect(api: Bridge) {
  check((await api.getNetworkId()) === 0, 'Select Preprod in your wallet. Mainnet is disabled.');
  if (api.cip142)
    check((await api.cip142.getNetworkMagic()) === 1, 'Select Preprod in your wallet.');
  const change = (await api.getChangeAddress()).toLowerCase();
  check(ADDRESS.test(change), 'A Preprod payment key address is required.');
  // Do not request automatic collateral creation. The preview always uses two
  // existing plain outputs and shows the return and maximum collateral loss.
  const coins = ((await api.getUtxos()) ?? []).map(coin).filter((x): x is Coin => !!x);
  return { change, coins };
}
export async function connect(
  name: WalletName,
  extensions: Record<string, Extension | undefined> = (
    window as unknown as { cardano: Record<string, Extension> }
  ).cardano,
) {
  const ext = extensions?.[name];
  check(wallets.includes(name) && ext, 'Install or unlock the selected wallet.');
  const supports = ext.supportedExtensions?.some(x => x.cip === 142);
  const api = await ext.enable(supports ? { extensions: [{ cip: 142 }] } : undefined);
  check(!supports || api.cip142, 'Wallet did not enable network verification.');
  const { change, coins } = await inspect(api);
  coins.sort((a, b) =>
    a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : a.ref.localeCompare(b.ref),
  );
  // Preserve the smallest usable collateral input, including when it is
  // the only large UTxO and a smaller one can cover a claim's network fee.
  const collateral = coins.findLast(x => x.amount >= 5_000_000n);
  const funds = coins.find(x => x.ref !== collateral?.ref);
  check(
    funds && collateral,
    'Keep two plain ADA outputs in the wallet, including at least 5 tADA for separate collateral.',
  );
  return { api, wallet: { change, funds, collateral }, name };
}
export async function sameWallet({ api, wallet }: Session) {
  const { change, coins } = await inspect(api);
  check(
    change === wallet.change &&
      [wallet.funds, wallet.collateral].every(x =>
        coins.some(c => x.ref === c.ref && x.amount === c.amount && x.address === c.address),
      ),
    'Your account or wallet inputs changed. Review a new transaction.',
  );
}
export async function withWitnesses(tx: Preview, witnessHex: string) {
  const decoded = CBOR.fromCBORHex(tx.unsigned);
  check(
    Array.isArray(decoded) && decoded[1] instanceof Map && decoded[2] === true,
    'Invalid transaction preview.',
  );
  const walletSet = CBOR.fromCBORHex(witnessHex);
  check(walletSet instanceof Map && walletSet.size === 1, 'A payment-key witness set is required.');
  const v = walletSet.get(0n);
  const keys = Array.isArray(v) ? v : v?.tag === 258 ? v.value : null;
  const required = new Set(tx.requiredKeys);
  check(
    Array.isArray(keys) && keys.length === required.size,
    'Unexpected or missing payment signatures.',
  );
  for (const entry of keys) {
    check(Array.isArray(entry) && entry.length === 2, 'Invalid witness.');
    const [pub, sig] = entry;
    check(
      pub instanceof Uint8Array &&
        pub.length === 32 &&
        sig instanceof Uint8Array &&
        sig.length === 64 &&
        required.delete(hex(blake2b224(pub))) &&
        (await verifyEd25519(sig, bytes(tx.txId), pub)).ok,
      'The wallet did not sign the preview with the expected keys.',
    );
  }
  decoded[1].set(0n, set(keys));
  const signed = encode(decoded);
  check(
    !required.size &&
      digest(Transaction.extractBodyBytes(signed)) === tx.txId &&
      signed.length <= tx.signedSize,
    'Signed body or size changed.',
  );
  return hex(signed);
}
// `spends` is the campaign state output the transaction spends. An opening
// spends none.
export type Pending = { txId: string; ttl: number; spends?: string };
export function pendingStatus(
  p: Pending,
  history: { hash: string }[],
  slot: number,
  stale: boolean,
) {
  if (stale) return 'pending';
  if (history.some(x => x.hash === p.txId)) return 'confirmed';
  return slot >= p.ttl ? 'expired' : 'pending';
}
export const pendingKey = (id: string) => `cosponsor.preprod.${id}`;
export function getPending(storage: Storage, id: string): Pending | null {
  const raw = storage.getItem(pendingKey(id));
  if (!raw) return null;
  const p = JSON.parse(raw);
  check(
    HASH.test(p?.txId) &&
      Number.isSafeInteger(p.ttl) &&
      p.ttl > 0 &&
      (p.spends === undefined || REF.test(p.spends)),
    'Unreadable pending record. Check your wallet history first.',
  );
  return { txId: p.txId, ttl: p.ttl, ...(p.spends ? { spends: p.spends as string } : {}) };
}
// A transaction can disappear after the first block in which we see it.
// Retain the last observation through its validity interval so a rollback
// restores the pending lock even after a page reload.
export function reconcilePending(
  storage: Storage,
  id: string,
  history: { hash: string; ref: string }[],
  slot: number,
  stale: boolean,
) {
  const key = pendingKey(id);
  const observed = `${id}.observed`;
  const last = getPending(storage, observed);
  let pending = getPending(storage, id);
  if (stale) return { pending, notice: '' };
  let notice = '';
  if (!pending && last && pendingStatus(last, history, slot, false) !== 'confirmed') {
    pending = last;
    notice = 'A previously confirmed transaction disappeared. Checking for a rollback.';
    storage.setItem(key, json(last));
    storage.removeItem(pendingKey(observed));
  }
  if (pending) {
    const outcome = pendingStatus(pending, history, slot, false);
    if (outcome === 'confirmed') {
      storage.setItem(pendingKey(observed), json(pending));
      notice = 'Confirmed on Preprod.';
    } else if (outcome === 'expired') {
      // Only one transaction can spend the state output. If another one did,
      // the history may lack this one only because the data source lies.
      notice =
        !pending.spends || history.at(-1)?.ref === pending.spends
          ? 'The transaction expired without a confirmed payment. Check the history below before making a new attempt.'
          : 'Your transaction is not in the history, but the campaign changed after you signed. It may have confirmed. Check your wallet history before making a new attempt.';
    }
    if (outcome !== 'pending') {
      storage.removeItem(key);
      pending = null;
    }
  }
  return { pending, notice };
}
export function lockOnce() {
  let busy = false;
  return async (fn: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } finally {
      busy = false;
    }
  };
}
// What the wallet said about a failed relay, as short plain text. It may help
// the user, but it never proves that the transaction was not relayed.
function walletText(e: unknown) {
  // CIP-30 wallets throw { code, info }. Others throw an Error or a string.
  const x = e as { info?: unknown; message?: unknown } | null | undefined;
  const text = typeof e === 'string' ? e : (x?.info ?? x?.message);
  if (typeof text !== 'string') return '';
  const plain = text.replace(/[\p{C}\s]+/gu, ' ').trim();
  return plain && ` Wallet message: ${[...plain].slice(0, 200).join('')}`;
}
export async function signAndRelay(
  session: Session,
  id: string,
  tx: Preview,
  slot: number,
  evaluate: () => Promise<string>,
  store: Storage,
  onPending: (p: Pending) => void,
) {
  const { api, wallet } = session;
  // Every opening gets a new campaign ID, and a wallet may offer another
  // output for a retry while the first opening is still valid. Lock every
  // opening from this browser until the chain passes the last one's TTL.
  const seed = tx.setup ? 'opening' : '';
  const checkPreview = () => {
    assertFresh(slot);
    check(preprodMs(tx.ttl) > Date.now(), 'Transaction expired. Refresh the campaign.');
    checkCosts(tx);
    check(
      !getPending(store, id),
      'A previous transaction is still pending. Check its status before retrying.',
    );
    // Compare with the reviewed chain slot. A device clock that passes
    // assertFresh() can still be up to 180 s fast.
    const opening = seed && getPending(store, seed);
    check(
      !opening || opening.ttl <= slot,
      'An earlier opening is still pending. Wait a few minutes before retrying.',
    );
    check(
      tx.body.get(15n) === 0n &&
        tx.requiredKeys.includes(keyOf(wallet.funds.address)) &&
        tx.requiredKeys.includes(keyOf(wallet.collateral.address)) &&
        digest(Transaction.extractBodyBytes(bytes(tx.unsigned))) === tx.txId &&
        digest(encode(tx.body)) === tx.txId,
      'Preview changed.',
    );
  };
  checkPreview();
  // The evaluator also matches both wallet outputs to the live Preprod UTxO
  // set. A testnet network ID alone cannot distinguish Preview from Preprod.
  check((await evaluate()) === tx.txId, 'Preprod evaluation did not match this transaction.');
  await sameWallet(session);
  checkPreview();
  const signed = await withWitnesses(tx, await api.signTx(tx.unsigned, true));
  await sameWallet(session);
  checkPreview();
  const inputs = (tx.body.get(0n) as { value: [Uint8Array, bigint][] }).value;
  const spends = inputs.map(([h, i]) => `${hex(h)}#${i}`).find(r => r !== wallet.funds.ref);
  const p = { txId: tx.txId, ttl: tx.ttl, ...(spends ? { spends } : {}) };
  // If the relay response is lost, preserve this exact ID across reloads.
  store.setItem(pendingKey(id), json(p));
  if (seed) store.setItem(pendingKey(seed), json(p));
  onPending(p);
  let relayed: unknown;
  let said = '';
  try {
    relayed = await api.submitTx(signed);
  } catch (e) {
    said = walletText(e);
  }
  check(
    String(relayed).toLowerCase() === tx.txId,
    `Relay confirmation unavailable. Check this transaction on Preprod before retrying.${said}`,
  );
}
