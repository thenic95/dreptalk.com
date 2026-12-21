import type { APIRoute } from 'astro';
import { z } from 'zod';
import { currentNetwork, runtimeEnv, jsonResponse } from '@/lib/api/response';
import { ADDRESS, HASH, KEY, campaign, check, keyOf, type Action } from '@/lib/cosponsor/campaign';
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
const reply = (data: unknown, status = 200) =>
  jsonResponse(data, status, { 'cache-control': 'no-store' });
// Unconfirmed openings per draft in any 24 hours. Each one stores the full
// metadata before anything is signed.
const PENDING_OPENINGS = 3;
const TOO_MANY = `This draft already has ${PENDING_OPENINGS} unconfirmed openings. Wait until one is confirmed, or try again tomorrow.`;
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
  if (!pilot(net.network, env) || !db || !env.RATE_LIMITER)
    return reply({ error: 'Unavailable' }, 404);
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
    return reply({ error: 'Too many requests. Please wait.' }, 429);
  if (request.method === 'GET') {
    if (id === 'head') {
      const hash = url.searchParams.get('hash') ?? '';
      if (!locals.user || !HASH.test(hash))
        return reply({ error: 'Sign in to open a campaign.' }, 403);
      const meta = await db
        .prepare(
          "SELECT cid,body FROM gov_action_metadata WHERE hash=? AND kind='cip108' AND deleting_at IS NULL",
        )
        .bind(hash)
        .first<{ cid: string; body: string }>();
      if (!meta) return reply({ error: 'Missing metadata' }, 404);
      try {
        return reply({
          ...(await head(api)),
          fundingPaused,
          metadata: meta.body,
          url: `ipfs://${meta.cid}`,
        });
      } catch {
        return reply({ error: 'Preprod parameters unavailable.' }, 503);
      }
    }
    if (!KEY.test(id)) return reply({ error: 'Unknown campaign.' }, 404);
    const record = await loadCampaign(db, id).catch(() => undefined);
    if (record === undefined)
      return reply({ error: 'Unable to verify the published campaign snapshot or script.' }, 409);
    if (!record) return reply({ error: 'Unknown campaign.' }, 404);
    const { c, metadata, projection } = record;
    const tx = url.searchParams.get('tx');
    if (tx && !HASH.test(tx)) return reply({ error: 'Invalid transaction.' }, 400);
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
    return reply({ error: 'Forbidden' }, 403);
  const read = await readBodyLimited(request.body, 12000);
  if (!read.ok) return reply({ error: 'Request too large' }, 413);
  try {
    const body = JSON.parse(new TextDecoder().decode(read.bytes));
    if (id === 'wallet') {
      check(locals.user, 'Sign in to publish metadata.');
      const { funds, collateral } = walletSchema.parse(body);
      await verifyCoins(api, [funds, collateral]);
      return reply({ verified: true });
    }
    const x = requestSchema.parse(body);
    const c = campaign(x.snapshot);
    const { kind, wallet } = x;
    let metadata: string | undefined;
    if (kind === 'create') {
      const user = locals.user;
      check(user, 'Sign in to open a campaign.');
      const drafts = await listOpenProposalDrafts(db, user.id);
      check(
        drafts.some(d => d.own && d.slug === c.s.draft),
        'Select your open draft.',
      );
      const row = await db
        .prepare(
          "SELECT body FROM gov_action_metadata WHERE hash=? AND cid=? AND kind='cip108' AND deleting_at IS NULL",
        )
        .bind(c.s.anchorHash, c.s.anchorUrl.slice(7))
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
        return reply({ error: TOO_MANY }, 429);
    } else check(await loadCampaign(db, c.id), 'Unknown campaign.');
    const ctx: Context =
      kind === 'create'
        ? { ...(await head(api)), registered: false, rewards: 0n }
        : context(c, await readChain(c, api));
    check(ctx.slot >= x.slot && ctx.slot - x.slot <= 90, 'Stale preview.');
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
      return reply({ error: TOO_MANY }, 429);
    return reply({ txId: tx.txId, fundingPaused });
  } catch (e) {
    // Reasons come from check(), zod and the Koios wrapper. None holds the token.
    const reason = e instanceof Error ? e.message : 'Unknown error';
    console.warn(`[cosponsor] ${id} refused: ${reason.slice(0, 200)}`);
    if (reason.startsWith('Sign in ')) return reply({ error: reason }, 403);
    if (
      reason.startsWith('Preprod chain data unavailable') ||
      (e instanceof Error && e.name === 'TimeoutError')
    )
      return reply({ error: 'Preprod chain data unavailable. Try again shortly.' }, 503);
    return reply(
      {
        error:
          'Cannot verify this transaction against current Preprod state. Refresh and review again.',
      },
      409,
    );
  }
};
export const GET = handle;
export const POST = handle;
