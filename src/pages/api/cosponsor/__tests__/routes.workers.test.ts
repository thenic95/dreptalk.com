import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as response from '@/lib/api/response.js';
import { resolveNetwork } from '@/lib/config/network.js';
import {
  addr,
  c,
  ledger,
  metadata,
  pledge,
  s,
  slot,
  wallet,
} from '@/lib/cosponsor/__tests__/example.js';
import { build } from '@/lib/cosponsor/builder.js';
import { campaign, preprodMs } from '@/lib/cosponsor/campaign.js';
import { json } from '@/lib/cosponsor/chain.js';
import { loadCampaign, register } from '@/lib/cosponsor/store.js';
import { encodeBech32 } from '@/lib/crypto/bech32.js';
import { hexToBytes as bytes } from '@/lib/crypto/hex.js';
import { createTopic } from '@/lib/db/forum.js';
import { mayReadFromReplica } from '@/lib/db/requestDb.js';
import { GET, POST } from '../[id].js';

const origin = 'https://preprod.dreptalk.com';
function call(id: string, data?: unknown, user: string | null = null, site = 'same-origin') {
  const url = new URL(`/api/cosponsor/${id}`, origin);
  const request = new Request(url, {
    method: data ? 'POST' : 'GET',
    headers: { 'sec-fetch-site': site, 'content-type': 'application/json' },
    body: data ? json(data) : undefined,
  });
  return (data ? POST : GET)({
    url,
    params: { id: id.split('?')[0] },
    request,
    locals: { user: user ? { id: user } : null },
  } as never);
}
function options(pause = false) {
  return {
    ...env,
    CARDANO_NETWORK: 'preprod',
    COSPONSOR_PILOT: 'rehearsal',
    COSPONSOR_PAUSE_FUNDING: pause ? 'true' : 'false',
  } as Cloudflare.Env;
}
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
  vi.spyOn(response, 'currentNetwork').mockReturnValue(resolveNetwork('preprod'));
  vi.spyOn(response, 'runtimeEnv').mockReturnValue(options());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mockSource(l: ReturnType<typeof ledger>, purposes = [{ purpose: 'mint', index: 0 }]) {
  const submitted: string[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const path = input.split('/api/v1/')[1];
    const args = init.body ? JSON.parse(String(init.body)) : null;
    if (path === 'ogmios') {
      expect(args.method).toBe('evaluateTransaction');
      submitted.push(args.params.transaction.cbor);
      return Response.json({
        result: purposes.map(validator => ({
          validator,
          budget: { memory: 500000, cpu: 100000000 },
        })),
      });
    }
    if (path === 'utxo_info') {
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
    }
    return Response.json(await l.api(path, args));
  });
  return submitted;
}

describe('CoSponsor API', () => {
  it('keeps mainnet dark and rejects cross-site writes, raw transaction forwarding and an unverified opening', async () => {
    vi.mocked(response.currentNetwork).mockReturnValue(resolveNetwork('mainnet'));
    expect((await call(c.id)).status).toBe(404);
    vi.mocked(response.currentNetwork).mockReturnValue(resolveNetwork('preprod'));
    expect((await call('evaluate', {}, null, 'cross-site')).status).toBe(403);
    expect((await call('evaluate', { cbor: 'ffee' })).status).toBe(409);
    expect((await call(`head?hash=${s.anchorHash}`)).status).toBe(403);
    vi.mocked(response.runtimeEnv).mockReturnValue(options(true));
    const data = { snapshot: s, wallet, slot, txId: 'aa'.repeat(32), kind: 'create' };
    expect((await call('evaluate', data, 'author')).status).toBe(409);
    expect(await loadCampaign(env.DB, c.id)).toBeNull();
  });
  it('only registers an owned, published draft after independently rebuilding the exact preview', async () => {
    const l = ledger();
    const upstream = mockSource(l);
    const tx = build(c, l.context(), wallet, { kind: 'create' });
    const data = { snapshot: s, wallet, slot, txId: tx.txId, kind: 'create' };
    await env.DB.prepare(
      'INSERT INTO gov_action_metadata(hash,cid,body,created_at) VALUES (?,?,?,?)',
    )
      .bind(s.anchorHash, s.anchorUrl.slice(7), metadata, Date.now())
      .run();
    const { topic } = await createTopic(env.DB, {
      categorySlug: 'proposal-drafts',
      authorId: 'author',
      title: 'Test campaign',
      bodyMd: 'x',
      bodyHtml: '<p>x</p>',
      source: 'user',
      now: Date.now(),
      rand: 'ab123',
    });
    await env.DB.prepare('UPDATE topics SET slug=? WHERE id=?').bind(s.draft, topic.id).run();
    // Fetching and opening both restart the grace period of the IPFS pin.
    const served = async () => {
      const row = await env.DB.prepare(
        'SELECT last_served_at AS at FROM gov_action_metadata WHERE hash=?',
      )
        .bind(s.anchorHash)
        .first<{ at: number | null }>();
      await env.DB.prepare('UPDATE gov_action_metadata SET last_served_at=NULL').run();
      return row?.at;
    };
    const seconds = Math.floor(Date.now() / 1000);
    expect((await call(`head?hash=${s.anchorHash}`, undefined, 'author')).status).toBe(200);
    expect(await served()).toBe(seconds);
    expect((await call('evaluate', data, 'other')).status).toBe(409);
    expect((await call('evaluate', { ...data, txId: 'ff'.repeat(32) }, 'author')).status).toBe(409);
    expect(upstream).toHaveLength(0);
    vi.mocked(response.runtimeEnv).mockReturnValue(options(true));
    const valid = await call('evaluate', data, 'author');
    expect(valid.status).toBe(200);
    expect(await served()).toBe(seconds);
    expect(await valid.json()).toMatchObject({ txId: tx.txId, fundingPaused: true });
    expect(upstream).toEqual([tx.unsigned]);
    expect((await loadCampaign(env.DB, c.id))?.projection).toBeNull();
    expect((await (await call(c.id)).json()).stale).toBe(true);
    l.h.slot = tx.ttl;
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(tx.ttl));
    const poll = () => call(`${c.id}?tx=${tx.txId}`).then(r => r.json());
    expect(await poll()).toMatchObject({
      stale: true,
      view: null,
      transaction: null,
      unopenedSlot: tx.ttl,
    });
    const live = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
      input.endsWith('/utxo_info')
        ? Response.json([{ tx_hash: s.seed.slice(0, 64), tx_index: 0, is_spent: true }])
        : live(input, init),
    );
    expect(await poll()).not.toHaveProperty('unopenedSlot');
  });
  it('allows public reads during a pause, resolves status from the chain and bypasses replica lag', async () => {
    const l = ledger();
    mockSource(l);
    await register(env.DB, c, metadata, Date.now());
    l.next({ kind: 'create' });
    const confirmed = l.next(pledge(1, 125000000n));
    vi.mocked(response.runtimeEnv).mockReturnValue(options(true));
    const res = await call(`${c.id}?tx=${confirmed.txId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({
      stale: false,
      fundingPaused: true,
      transaction: { hash: confirmed.txId },
    });
    expect(await (await call(`${c.id}?tx=${'99'.repeat(32)}`)).json()).toMatchObject({
      transaction: null,
    });
    expect(mayReadFromReplica(new Request(`${origin}/cosponsor/${c.id}/`))).toBe(false);
    expect(mayReadFromReplica(new Request(`${origin}/api/cosponsor/${c.id}`))).toBe(false);
  });
  // The route gives one answer for every refusal. Each case therefore changes
  // one thing in a request that is accepted otherwise.
  it('refuses to check a wallet or open a campaign for the wrong draft', async () => {
    const l = ledger();
    mockSource(l);
    expect((await call('wallet', wallet, 'author')).status).toBe(200);
    expect((await call('wallet', wallet)).status).toBe(403);
    await env.DB.prepare(
      'INSERT INTO gov_action_metadata(hash,cid,body,created_at) VALUES (?,?,?,?)',
    )
      .bind(s.anchorHash, s.anchorUrl.slice(7), metadata, Date.now())
      .run();
    const request = async (draft: string, rand: string) => {
      const { topic } = await createTopic(env.DB, {
        categorySlug: 'proposal-drafts',
        authorId: 'author',
        title: 'Test campaign',
        bodyMd: 'x',
        bodyHtml: '<p>x</p>',
        source: 'user',
        now: Date.now(),
        rand,
      });
      await env.DB.prepare('UPDATE topics SET slug=? WHERE id=?').bind(draft, topic.id).run();
      const other = campaign({ ...s, draft });
      const { txId } = build(other, l.context(), wallet, { kind: 'create' });
      return { snapshot: other.s, wallet, slot, txId, kind: 'create' };
    };
    const wrong = await request('unrelated-draft', 'ab124');
    expect((await call('evaluate', wrong, 'author')).status).toBe(409);
    const right = await request(s.draft, 'ab125');
    expect((await call('evaluate', right, 'author')).status).toBe(200);
  });
  it('refuses an unknown campaign, a stale preview and a payout address that is not the payer', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    const request = (n: number) => {
      const action = pledge(n, 400000000n);
      const tx = build(c, l.context(), wallet, action);
      const address = action.kind === 'pledge' ? action.credit.address : '';
      const body = { snapshot: s, wallet, slot: l.h.slot, txId: tx.txId, kind: 'pledge' };
      return { tx, data: { ...body, amount: '400000000', address } };
    };
    const { tx, data } = request(1);
    expect(data.address).toBe(wallet.funds.address);
    mockSource(
      l,
      tx.purposes.map(x => ({ purpose: x.tag, index: x.index })),
    );
    expect((await call('evaluate', data)).status).toBe(409);
    await register(env.DB, c, metadata, Date.now());
    expect((await call('evaluate', data)).status).toBe(200);
    expect(addr(3)).not.toBe(wallet.funds.address);
    expect((await call('evaluate', request(3).data)).status).toBe(409);
    l.h.slot += 91;
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(l.h.slot));
    const late = await call('evaluate', data);
    expect([late.status, await late.json()]).toEqual([
      409,
      { error: 'This preview is too old. Review the transaction again.' },
    ]);
  });
});
