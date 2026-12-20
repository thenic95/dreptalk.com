import { ed25519 } from '@noble/curves/ed25519.js';
import { Transaction } from '@evolution-sdk/evolution';
import { vi } from 'vitest';
import { blake2b224 } from '../../crypto/blake.js';
import { bytesToHex as hex, hexToBytes as bytes } from '../../crypto/hex.js';
import { digest, encode, reference } from '../campaign.js';
import { set } from '../builder.js';
import { wallet } from './example.js';

// Deterministic throwaway key for verifying a CIP-30 round trip in memory.
// These inputs are fixtures, never broadcast or used by the local node.
export function bridge() {
  const secret = new Uint8Array(32).fill(42);
  const pub = ed25519.getPublicKey(secret);
  const payment = `00${hex(blake2b224(pub))}${'33'.repeat(28)}`;
  const funds = hex(encode([reference(wallet.funds.ref), [bytes(payment), wallet.funds.amount]]));
  const collateral = hex(
    encode([
      reference(wallet.collateral.ref),
      new Map<bigint, bigint | Uint8Array>([
        [0n, bytes(payment)],
        [1n, wallet.collateral.amount],
      ]),
    ]),
  );
  const txid = (raw: string) => digest(Transaction.extractBodyBytes(bytes(raw)));
  const api = {
    getNetworkId: vi.fn(async () => 0),
    getChangeAddress: vi.fn(async () => payment),
    getUtxos: vi.fn(async () => [funds, collateral]),
    getRewardAddresses: vi.fn(async () => [`e0${'33'.repeat(28)}`]),
    signData: vi.fn(async () => ({ key: 'aa', signature: 'bb' })),
    cip142: { getNetworkMagic: vi.fn(async () => 1) },
    signTx: vi.fn(async (raw: string) => {
      const signature = ed25519.sign(bytes(txid(raw)), secret);
      return hex(encode(new Map([[0n, set([[pub, signature]])]])));
    }),
    submitTx: vi.fn(async (raw: string) => txid(raw)),
  };
  const entry = { enable: vi.fn(async () => api), supportedExtensions: [{ cip: 142 }] };
  return { api, entry, payment, extensions: { lace: entry, eternl: entry } };
}
