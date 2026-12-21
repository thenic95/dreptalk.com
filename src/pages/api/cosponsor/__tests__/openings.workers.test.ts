import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as response from '@/lib/api/response.js';
import { resolveNetwork } from '@/lib/config/network.js';
import { ledger, metadata, s, url, wallet } from '@/lib/cosponsor/__tests__/example.js';
import { build } from '@/lib/cosponsor/builder.js';
import { digest, epochStart, preprodMs, utf8 } from '@/lib/cosponsor/campaign.js';
import { freeze, json } from '@/lib/cosponsor/chain.js';
import { encodeBech32 } from '@/lib/crypto/bech32.js';
import { hexToBytes as bytes } from '@/lib/crypto/hex.js';
import { createTopic } from '@/lib/db/forum.js';
import { POST } from '../[id].js';

const db = env.DB;
const BOUND =
  'This draft already has 3 unconfirmed openings. Wait until one is confirmed, or try again tomorrow.';
// A second owned draft with its own published document.
const other = JSON.stringify({
  body: {
    ...JSON.parse(metadata).body,
    references: [
      { '@type': 'Other', label: 'Draft', uri: 'https://preprod.dreptalk.com/t/other/' },
    ],
  },
});
const otherUrl = 'ipfs://bafkreiotherdraftdocument000000000000000000000000000000';
let l: ReturnType<typeof ledger>;
let nonce = 0;
let lifetime: number;

beforeEach(async () => {
  l = ledger();
  lifetime = s.lifetime;
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(l.h.slot));
  vi.spyOn(response, 'currentNetwork').mockReturnValue(resolveNetwork('preprod'));
  vi.spyOn(response, 'runtimeEnv').mockReturnValue({
    ...env,
    CARDANO_NETWORK: 'preprod',
    COSPONSOR_PILOT: 'rehearsal',
  } as Cloudflare.Env);
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const path = input.split('/api/v1/')[1];
    const args = init.body ? JSON.parse(String(init.body)) : null;
    if (path === 'ogmios')
      return Response.json({
        result: [
          { validator: { purpose: 'mint', index: 0 }, budget: { memory: 500000, cpu: 100000000 } },
        ],
      });
    if (path === 'utxo_info')
      return Response.json(
        [wallet.funds, wallet.collateral].map(x => ({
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
    const rows = (await l.api(path, args)) as object[];
    return Response.json(
      path.startsWith('epoch_params')
        ? rows.map(x => ({ ...x, gov_action_lifetime: lifetime }))
        : rows,
    );
  });
  for (const [hash, cid, body] of [
    [s.anchorHash, url.slice(7), metadata],
    [digest(utf8(other)), otherUrl.slice(7), other],
  ])
    await db
      .prepare('INSERT INTO gov_action_metadata(hash,cid,body,created_at) VALUES (?,?,?,?)')
      .bind(hash, cid, body, Date.now())
      .run();
  for (const [slug, rand] of [
    [s.draft, 'ab201'],
    ['other', 'ab202'],
  ]) {
    const { topic } = await createTopic(db, {
      categorySlug: 'proposal-drafts',
      authorId: 'author',
      title: `Draft ${slug}`,
      bodyMd: 'x',
      bodyHtml: '<p>x</p>',
      source: 'user',
      now: Date.now(),
      rand,
    });
    await db.prepare('UPDATE topics SET slug=? WHERE id=?').bind(slug, topic.id).run();
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// One unsigned opening with a fresh nonce, as Open.tsx sends it.
function opening(draft = s.draft, n = ++nonce) {
  const [doc, link] = draft === s.draft ? [metadata, url] : [other, otherUrl];
  const params = { ...l.context().params, gov_action_lifetime: lifetime };
  const x = freeze(
    params,
    s.seed,
    draft,
    link,
    doc,
    epochStart(s.epoch + 1),
    n.toString(16).padStart(32, '0'),
  );
  const tx = build(x, { slot: l.h.slot, params, registered: false, rewards: 0n }, wallet, {
    kind: 'create',
  });
  return {
    id: x.id,
    data: { snapshot: x.s, wallet, slot: l.h.slot, txId: tx.txId, kind: 'create' },
  };
}
async function evaluate(data: unknown) {
  const href = new URL('/api/cosponsor/evaluate', 'https://preprod.dreptalk.com');
  const res = await POST({
    url: href,
    params: { id: 'evaluate' },
    request: new Request(href, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin' },
      body: json(data),
    }),
    locals: { user: { id: 'author' } },
  } as never);
  return [res.status, await res.json()];
}
const rows = async (draft: string) =>
  (await db
    .prepare('SELECT COUNT(*) AS n FROM cosponsor_campaigns WHERE draft_slug=?')
    .bind(draft)
    .first<{ n: number }>())!.n;
const documents = async () =>
  (
    await db
      .prepare('SELECT anchor_hash AS hash, metadata FROM cosponsor_metadata')
      .all<{ hash: string; metadata: string }>()
  ).results;

describe('unconfirmed openings per draft', () => {
  it('registers three unsigned openings for a draft and refuses the fourth', {
    timeout: 60_000,
  }, async () => {
    const first = opening();
    expect((await evaluate(first.data))[0]).toBe(200);
    for (let i = 0; i < 2; i++) expect((await evaluate(opening().data))[0]).toBe(200);
    expect(await evaluate(opening().data)).toEqual([429, { error: BOUND }]);
    expect(await rows(s.draft)).toBe(3);
    // The three openings share one copy of the document.
    expect(await documents()).toEqual([{ hash: s.anchorHash, metadata }]);
    // The same opening evaluated again, as the wallet step does, is not a new one.
    expect((await evaluate(first.data))[0]).toBe(200);
    // The bound is per draft.
    expect((await evaluate(opening('other').data))[0]).toBe(200);
  });

  it('stops counting an opening once it is confirmed, or after a day', {
    timeout: 60_000,
  }, async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const next = opening();
      expect((await evaluate(next.data))[0]).toBe(200);
      ids.push(next.id);
    }
    expect((await evaluate(opening().data))[0]).toBe(429);
    await db
      .prepare("UPDATE cosponsor_campaigns SET projection='{}' WHERE id=?")
      .bind(ids[0])
      .run();
    expect((await evaluate(opening().data))[0]).toBe(200);
    expect((await evaluate(opening().data))[0]).toBe(429);
    l.h.slot += 86401;
    vi.mocked(Date.now).mockReturnValue(preprodMs(l.h.slot));
    expect((await evaluate(opening().data))[0]).toBe(200);
  });

  it('refuses an opening with an implausible governance lifetime', {
    timeout: 60_000,
  }, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The page refuses this too. Here the chain data source agrees with it.
    lifetime = 16;
    expect((await evaluate(opening().data))[0]).toBe(409);
    expect(warn.mock.calls).toEqual([
      [
        '[cosponsor] evaluate refused: Unexpected Preprod governance parameters. Do not open or fund this campaign.',
      ],
    ]);
    expect(await rows(s.draft)).toBe(0);
    expect(await documents()).toEqual([]);
    lifetime = 15;
    expect((await evaluate(opening().data))[0]).toBe(200);
  });

  it('holds the bound for openings that arrive together', { timeout: 60_000 }, async () => {
    const replies = await Promise.all(Array.from({ length: 6 }, () => evaluate(opening().data)));
    expect(replies.map(([status]) => status).sort()).toEqual([200, 200, 200, 429, 429, 429]);
    expect(replies.filter(([status]) => status === 429)).toEqual(
      Array(3).fill([429, { error: BOUND }]),
    );
    expect(await rows(s.draft)).toBe(3);
  });
});
