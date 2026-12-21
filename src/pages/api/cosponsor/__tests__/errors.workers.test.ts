import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as response from '@/lib/api/response.js';
import { resolveNetwork } from '@/lib/config/network.js';
import { c, ledger, metadata, pledge, wallet } from '@/lib/cosponsor/__tests__/example.js';
import { build } from '@/lib/cosponsor/builder.js';
import { preprodMs } from '@/lib/cosponsor/campaign.js';
import { json } from '@/lib/cosponsor/chain.js';
import { register } from '@/lib/cosponsor/store.js';
import { encodeBech32 } from '@/lib/crypto/bech32.js';
import { hexToBytes as bytes } from '@/lib/crypto/hex.js';
import { POST } from '../[id].js';

const GENERIC =
  'Cannot verify this transaction against current Preprod state. Refresh and review again.';
const TOKEN = 'test-koios-token-never-logged';
let l: ReturnType<typeof ledger>;
let down = false;
let ogmios: unknown;

function call(id: string, body: string, user: string | null = null) {
  const url = new URL(`/api/cosponsor/${id}`, 'https://preprod.dreptalk.com');
  return POST({
    url,
    params: { id },
    request: new Request(url, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin' },
      body,
    }),
    locals: { user: user ? { id: user } : null },
  } as never);
}
// A pledge the route accepts. The tests change one thing at a time.
function pledgeRequest(slot = l.h.slot) {
  const tx = build(c, { ...l.context(), slot }, wallet, pledge(1, 400000000n));
  ogmios = {
    result: tx.purposes.map(x => ({
      validator: { purpose: x.tag, index: x.index },
      budget: { memory: 500000, cpu: 100000000 },
    })),
  };
  return json({
    snapshot: c.s,
    wallet,
    slot,
    txId: tx.txId,
    kind: 'pledge',
    amount: '400000000',
    address: wallet.funds.address,
  });
}
beforeEach(async () => {
  l = ledger();
  down = false;
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(l.h.slot));
  vi.spyOn(response, 'currentNetwork').mockReturnValue(resolveNetwork('preprod'));
  vi.spyOn(response, 'runtimeEnv').mockReturnValue({
    ...env,
    CARDANO_NETWORK: 'preprod',
    COSPONSOR_PILOT: 'rehearsal',
    KOIOS_API_KEY: TOKEN,
  } as Cloudflare.Env);
  l.next({ kind: 'create' });
  await register(env.DB, c, metadata, Date.now());
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    if (down) return new Response('down', { status: 503 });
    const path = input.split('/api/v1/')[1];
    const args = init.body ? JSON.parse(String(init.body)) : null;
    if (path === 'ogmios') return Response.json(ogmios);
    if (path === 'utxo_info')
      return Response.json(
        [wallet.funds, wallet.collateral]
          .filter(x => args._utxo_refs.includes(x.ref))
          .map(x => ({
            tx_hash: x.ref.slice(0, 64),
            tx_index: 0,
            is_spent: false,
            address: encodeBech32('addr_test', bytes(x.address)),
            value: String(x.amount),
            asset_list: [],
            reference_script: null,
            datum_hash: null,
          })),
      );
    return Response.json(await l.api(path, args));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('evaluation refusals', () => {
  it('names the kind of failure in the status and logs one reason line, never the token', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Controls: the same requests are accepted.
    expect((await call('evaluate', pledgeRequest())).status).toBe(200);
    expect((await call('wallet', json(wallet), 'author')).status).toBe(200);
    const seen: Record<string, unknown> = {};
    const record = async (name: string, res: Response) => {
      seen[name] = [res.status, await res.json()];
    };
    await record('signedOut', await call('wallet', json(wallet)));
    down = true;
    await record('koiosDown', await call('evaluate', pledgeRequest()));
    down = false;
    const data = pledgeRequest();
    ogmios = {
      error: { code: 3010, message: 'Some scripts of the transactions terminated with error(s).' },
    };
    await record('scriptFailure', await call('evaluate', data));
    await record('badJson', await call('evaluate', '{'));
    expect(seen).toEqual({
      signedOut: [403, { error: 'Sign in to publish metadata.' }],
      koiosDown: [503, { error: 'Preprod chain data unavailable. Try again shortly.' }],
      scriptFailure: [409, { error: GENERIC }],
      badJson: [409, { error: GENERIC }],
    });
    const lines = warn.mock.calls.map(args => String(args[0]));
    expect(lines.slice(0, 3)).toEqual([
      '[cosponsor] wallet refused: Sign in to publish metadata.',
      '[cosponsor] evaluate refused: Preprod chain data unavailable (503).',
      '[cosponsor] evaluate refused: Evaluation failed.',
    ]);
    expect(lines[3]).toMatch(/^\[cosponsor\] evaluate refused: /);
    expect(lines).toHaveLength(4);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
  });

  it('refuses a preview made for a later slot than the chain has reached', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await call('evaluate', pledgeRequest())).status).toBe(200);
    const res = await call('evaluate', pledgeRequest(l.h.slot + 1));
    expect([res.status, await res.json()]).toEqual([409, { error: GENERIC }]);
    expect(warn.mock.calls).toEqual([['[cosponsor] evaluate refused: Stale preview.']]);
  });

  it('asks a signed-out user to sign in before opening a campaign', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { amount: _, address: __, ...rest } = JSON.parse(pledgeRequest());
    const res = await call('evaluate', json({ ...rest, kind: 'create' }));
    expect([res.status, await res.json()]).toEqual([403, { error: 'Sign in to open a campaign.' }]);
  });
});
