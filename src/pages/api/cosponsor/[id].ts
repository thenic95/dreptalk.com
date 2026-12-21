import type { APIRoute } from 'astro';
import { z } from 'zod';
import { currentNetwork, runtimeEnv, jsonResponse } from '@/lib/api/response';
import {
  ADDRESS,
  HASH,
  KEY,
  campaign,
  check,
  keyOf,
  plausible,
  type Action,
} from '@/lib/cosponsor/campaign';
import {
  context,
  head,
  koios,
  readChain,
  UnconfirmedOpening,
  unspentSeed,
  verifyCoins,
  walletSchema,
} from '@/lib/cosponsor/chain';
import { build, verifyEvaluation, type Context } from '@/lib/cosponsor/builder';
import { ERRORS, PENDING_OPENINGS, type ErrorKey } from '@/lib/cosponsor/errors';
import { pilot } from '@/lib/cosponsor/gate';
import { register, loadCampaign, pendingOpenings } from '@/lib/cosponsor/store';
import { readBodyLimited } from '@/lib/http/bodyLimit';
import { isSameOriginRequest } from '@/lib/http/origin';
import { checkRate } from '@/lib/rate';
import { clientIpFrom } from '@/lib/http/clientIp';
import { listOpenProposalDrafts } from '@/lib/db/proposalDrafts';
import { mapOgmiosEvaluation } from '@/lib/governance/evaluateContract';
import { draftSlugsFromReferences } from '@/lib/governance/draftLink';

export const prerender = false;
// Errors go through refuse(), so the page knows every text it can receive.
const reply = (data: { error?: never; [key: string]: unknown }) =>
  jsonResponse(data, 200, { 'cache-control': 'no-store' });
const refuse = (key: ErrorKey, status: number) =>
  jsonResponse({ error: ERRORS[key] }, status, { 'cache-control': 'no-store' });
const requestSchema = z.strictObject({
  snapshot: z.unknown(),
  wallet: walletSchema,
  slot: z.number().int().positive(),
  txId: z.string().regex(HASH),
  kind: z.enum(['create', 'pledge', 'submit', 'collect-return', 'refund', 'claim']),
  amount: z
    .string()
    .regex(/^[1-9][0-9]{0,16}$/)
    .optional(),
  address: z.string().regex(ADDRESS).optional(),
});

const handle: APIRoute = async ({ request, locals, params, url }) => {
  const net = currentNetwork();
  const env = runtimeEnv(locals),
    db = env.DB;
  const id = params.id ?? '';
  if (!pilot(net.network, env) || !db || !env.RATE_LIMITER) return refuse('unavailable', 404);
  const api = koios(net.koiosBaseUrl, env.KOIOS_API_KEY);
  // Advisory only. Direct builders may still evaluate and submit a valid
  // transaction, including any repayment, without an operator decision.
  const fundingPaused = env.COSPONSOR_PAUSE_FUNDING === 'true';
  if (
    !(await checkRate(env.RATE_LIMITER, `cosponsor:${clientIpFrom(request.headers)}`, {
      max: 40,
      windowSec: 60,
      now: Date.now(),
    }))
  )
    return refuse('rate', 429);
  if (request.method === 'GET') {
    if (id === 'head') {
      const hash = url.searchParams.get('hash') ?? '';
      if (!locals.user || !HASH.test(hash)) return refuse('signIn', 403);
      // Restart the pin's grace period. An opening may follow.
      const meta = await db
        .prepare(
          "UPDATE gov_action_metadata SET last_served_at=? WHERE hash=? AND kind='cip108' AND deleting_at IS NULL RETURNING cid,body",
        )
        .bind(Math.floor(Date.now() / 1000), hash)
        .first<{ cid: string; body: string }>();
      if (!meta) return refuse('metadata', 404);
      try {
        return reply({
          ...(await head(api)),
          fundingPaused,
          metadata: meta.body,
          url: `ipfs://${meta.cid}`,
        });
      } catch {
        return refuse('parameters', 503);
      }
    }
    if (!KEY.test(id)) return refuse('campaign', 404);
    const record = await loadCampaign(db, id).catch(() => undefined);
    if (record === undefined) return refuse('snapshot', 409);
    if (!record) return refuse('campaign', 404);
    const { c, metadata, projection } = record;
    const tx = url.searchParams.get('tx');
    if (tx && !HASH.test(tx)) return refuse('transaction', 400);
    try {
      const view = await readChain(c, api);
      const event = tx ? view.history.find(x => x.hash === tx) : null;
      return reply({
        snapshot: c.s,
        metadata,
        view,
        fundingPaused,
        stale: false,
        transaction: event ?? null,
      });
    } catch (e) {
      const unopenedSlot =
        tx &&
        !projection &&
        e instanceof UnconfirmedOpening &&
        (await unspentSeed(c, api).catch(() => false))
          ? e.slot
          : undefined;
      return reply({
        snapshot: c.s,
        metadata,
        unopenedSlot,
        view: projection,
        fundingPaused,
        stale: true,
        transaction: null,
      });
    }
  }
  if ((id !== 'evaluate' && id !== 'wallet') || !isSameOriginRequest(request))
    return refuse('forbidden', 403);
  const read = await readBodyLimited(request.body, 12000);
  if (!read.ok) return refuse('size', 413);
  try {
    const body = JSON.parse(new TextDecoder().decode(read.bytes));
    if (id === 'wallet') {
      check(locals.user, ERRORS.signInPublish);
      const { funds, collateral } = walletSchema.parse(body);
      await verifyCoins(api, [funds, collateral]);
      return reply({ verified: true });
    }
    const x = requestSchema.parse(body);
    const c = campaign(x.snapshot);
    const { kind, wallet } = x;
    // The page checks this too. A modified page must not get past it.
    if (kind === 'create' || kind === 'pledge' || kind === 'submit') plausible(c.s);
    let metadata: string | undefined;
    if (kind === 'create') {
      const user = locals.user;
      check(user, ERRORS.signIn);
      const drafts = await listOpenProposalDrafts(db, user.id);
      check(
        drafts.some(d => d.own && d.slug === c.s.draft),
        'Select your open draft.',
      );
      const row = await db
        .prepare(
          "UPDATE gov_action_metadata SET last_served_at=? WHERE hash=? AND cid=? AND kind='cip108' AND deleting_at IS NULL RETURNING body",
        )
        .bind(Math.floor(Date.now() / 1000), c.s.anchorHash, c.s.anchorUrl.slice(7))
        .first<{ body: string }>();
      check(
        row &&
          draftSlugsFromReferences(JSON.parse(row.body).body.references, net.siteOrigin)[0] ===
            c.s.draft,
        'Missing draft reference.',
      );
      metadata = row.body;
      // Refuse early, before any Koios call. register() enforces the bound.
      // Re-evaluating an opening that is already registered stays allowed.
      if ((await pendingOpenings(db, c, Date.now())) >= PENDING_OPENINGS)
        return refuse('openings', 429);
    } else check(await loadCampaign(db, c.id), 'Unknown campaign.');
    const ctx: Context =
      kind === 'create'
        ? { ...(await head(api)), registered: false, rewards: 0n }
        : context(c, await readChain(c, api));
    if (ctx.slot - x.slot > 90) return refuse('stale', 409);
    check(ctx.slot >= x.slot, 'Stale preview.');
    await verifyCoins(api, [wallet.funds, wallet.collateral]);
    const address = x.address ?? wallet.funds.address;
    if (kind === 'pledge') check(address === wallet.funds.address, 'Unexpected payout address.');
    if (kind === 'claim' || kind === 'refund')
      check(
        ctx.current?.state.credits.some(r => r.address === address),
        'Unknown payout address.',
      );
    const action: Action =
      kind === 'pledge'
        ? { kind, credit: { address, amount: BigInt(x.amount ?? '0') } }
        : kind === 'claim' || kind === 'refund'
          ? { kind, keys: [keyOf(address)] }
          : { kind };
    // Forward only the bytes of a transaction independently rebuilt here.
    const tx = build(c, { ...ctx, slot: x.slot }, wallet, action);
    check(tx.txId === x.txId, 'Preview no longer current.');
    const result = mapOgmiosEvaluation(
      await api('ogmios', {
        jsonrpc: '2.0',
        method: 'evaluateTransaction',
        params: { transaction: { cbor: tx.unsigned }, additionalUtxo: [] },
        id: null,
      }),
    );
    check(result && 'redeemers' in result, 'Evaluation failed.');
    verifyEvaluation(
      tx,
      result.redeemers.map(e => ({
        tag: e.redeemer_tag,
        index: e.redeemer_index,
        mem: Number(e.ex_units.mem),
        steps: Number(e.ex_units.steps),
      })),
    );
    if (metadata && !(await register(db, c, metadata, Date.now(), PENDING_OPENINGS)))
      return refuse('openings', 429);
    return reply({ txId: tx.txId, fundingPaused });
  } catch (e) {
    // Reasons come from check(), zod and the Koios wrapper. None holds the token.
    const reason = e instanceof Error ? e.message : 'Unknown error';
    console.warn(`[cosponsor] ${id} refused: ${reason.slice(0, 200)}`);
    if (reason === ERRORS.signIn) return refuse('signIn', 403);
    if (reason === ERRORS.signInPublish) return refuse('signInPublish', 403);
    if (
      reason.startsWith('Preprod chain data unavailable') ||
      (e instanceof Error && e.name === 'TimeoutError')
    )
      return refuse('chain', 503);
    return refuse('refused', 409);
  }
};
export const GET = handle;
export const POST = handle;
