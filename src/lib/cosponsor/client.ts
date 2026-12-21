import { z } from 'zod';
import {
  KEY,
  HASH,
  ADDRESS,
  campaign,
  check,
  digest,
  utf8,
  preprodMs,
  epochStart,
  readDatum,
  lovelace,
  type Action,
  type Campaign,
} from './campaign.js';
import { hexToBytes as bytes } from '../crypto/hex.js';
import { paramsSchema, build, type Preview, type Context } from './builder.js';
import {
  assertFresh,
  event as readEvent,
  freeze,
  json,
  newNonce,
  type View,
} from './chain.js';
import {
  connect,
  signAndRelay,
  sameWallet,
  type Session,
  type Pending,
  type WalletName,
} from './wallet.js';

export const metadataSchema = z.object({
  body: z.object({
    title: z.string(),
    abstract: z.string(),
    motivation: z.string(),
    rationale: z.string(),
  }),
});
export type FormFields = z.infer<typeof metadataSchema>['body'] & {
  references: readonly { label: string; uri: string }[];
  surveyRef: string;
  signAsAuthor: boolean;
  authorName: string;
};
// The only error texts the CoSponsor API sends (src/pages/api/cosponsor/[id].ts).
// Any other text from that API is not shown, so a changed response cannot
// put its own instructions in the page.
const SERVER_ERRORS = new Set([
  'Unavailable',
  'Too many requests. Please wait.',
  'Sign in to open a campaign.',
  'Missing metadata',
  'Preprod parameters unavailable.',
  'Unable to verify the published campaign snapshot or script.',
  'Unknown campaign.',
  'Invalid transaction.',
  'Forbidden',
  'Request too large',
  'Cannot verify this transaction against current Preprod state. Refresh and review again.',
]);
export async function request<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: data ? 'POST' : 'GET',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: data ? json(data) : undefined,
    signal: AbortSignal.timeout(45000),
  });
  // A parse error would quote the start of the body.
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok || body === undefined) {
    const problem = z.object({ error: z.string() }).safeParse(body);
    const shown =
      problem.success &&
      (!path.startsWith('/api/cosponsor/') || SERVER_ERRORS.has(problem.data.error));
    throw new Error(
      shown ? problem.data.error : `Preprod service is unavailable (${response.status}).`,
    );
  }
  return body as T;
}

const entry = z.object({ address: z.string().regex(ADDRESS), amount: lovelace });
const historySchema = z
  .array(
    z.object({
      ref: z.string(),
      hash: z.string().regex(HASH),
      fee: lovelace,
      withdrawn: lovelace,
      payoutTopUp: lovelace,
      credited: z.array(entry),
      paid: z.array(entry),
      stage: z.enum(['Funding', 'Submitted', 'Returned', 'Refunding', 'Closed']),
    }),
  )
  .min(1);
export function verifyView(c: Campaign, view: View) {
  const events = historySchema.parse(view.history);
  const state = readDatum(bytes(view.current.datum), c.s);
  const submitted = events.filter(e => e.stage === 'Submitted');
  if (view.submissionCbor) {
    check(submitted.length === 1, 'Expected exactly one confirmed submission.');
    const proof = readEvent(c, submitted[0].hash, view.submissionCbor);
    check(
      proof.state.stage === 'Submitted' &&
        proof.ref === submitted[0].ref &&
        proof.state.integrity === state.integrity &&
        submitted[0].fee === proof.fee,
      'Confirmed proposal does not match the published campaign.',
    );
  } else
    check(!submitted.length && !state.integrity, 'Missing the confirmed proposal transaction.');
  const unspent = new Map<string, bigint>();
  const seen = new Set<string>();
  let principal = 0n;
  for (const event of events) {
    check(
      !seen.has(event.hash) && event.ref.startsWith(`${event.hash}#`),
      'Invalid transaction history.',
    );
    seen.add(event.hash);
    for (const credit of event.credited) {
      const amount = BigInt(credit.amount);
      check(amount >= BigInt(c.s.minimum), 'Invalid credit.');
      principal += amount;
      unspent.set(credit.address, (unspent.get(credit.address) ?? 0n) + amount);
    }
    for (const payout of event.paid) {
      check(unspent.get(payout.address) === BigInt(payout.amount), 'Invalid repayment.');
      unspent.delete(payout.address);
    }
  }
  check(
    events.at(-1)?.ref === view.current.ref &&
      events.at(-1)?.stage === state.stage &&
      principal <= BigInt(c.s.target) &&
      unspent.size === state.credits.length &&
      state.credits.every(x => x.amount === unspent.get(x.address)),
    'Balances do not match the confirmed campaign state.',
  );
  check(
    view.tip.abs_slot === view.slot && view.tip.epoch_no === view.params.epoch_no,
    'Inconsistent chain tip.',
  );
  paramsSchema.parse(view.params);
  lovelace.parse(view.rewards);
  return state;
}
export async function readPublication(id: string, pending: Pending | null) {
  check(KEY.test(id), 'Invalid campaign identifier.');
  const result = await request<{
    snapshot: unknown;
    metadata: string;
    stale: boolean;
    fundingPaused?: boolean;
    view: View | null;
    unopenedSlot?: number;
  }>(`/api/cosponsor/${id}${pending ? `?tx=${pending.txId}` : ''}`);
  const c = campaign(result.snapshot);
  check(
    c.id === id && digest(utf8(result.metadata)) === c.s.anchorHash,
    'Published script or metadata does not match the campaign.',
  );
  metadataSchema.parse(JSON.parse(result.metadata));
  const { metadata, view } = result;
  const state = view && verifyView(c, view);
  const stale = result.stale !== false || !view;
  if (!stale) assertFresh(view.slot);
  const unopenedSlot =
    !view && pending && result.unopenedSlot !== undefined
      ? z.number().int().positive().parse(result.unopenedSlot)
      : undefined;
  if (unopenedSlot) assertFresh(unopenedSlot);
  return {
    c,
    metadata,
    view,
    state,
    stale,
    unopenedSlot,
    fundingPaused: result.fundingPaused === true,
  };
}
export type Publication = Awaited<ReturnType<typeof readPublication>>;
// Plutus cannot read protocol parameters, so the collection date is frozen
// from the lifetime the chain data source reports at opening. Refuse a value
// outside 1 to 15 epochs before anyone locks principal behind it. Repayment
// and the standalone recovery tool never call this.
function plausible(s: Campaign['s']) {
  check(
    s.lifetime >= 1 && s.lifetime <= 15,
    'Unexpected Preprod governance parameters. Do not open or fund this campaign.',
  );
}
export type Review = {
  c: Campaign;
  metadata: string;
  session: Session;
  tx: Preview;
  action: Action;
  slot: number;
  ref?: string;
  address?: string;
};

export async function prepare(
  c: Campaign,
  metadata: string,
  ctx: Context,
  name: WalletName,
  kind: Exclude<Action['kind'], 'create'>,
  principal?: bigint,
  address?: string,
): Promise<Review> {
  if (kind === 'pledge' || kind === 'submit') plausible(c.s);
  const session = await connect(name);
  const destination = kind === 'pledge' ? session.wallet.funds.address : address;
  const action: Action =
    kind === 'pledge'
      ? { kind, credit: { address: session.wallet.funds.address, amount: principal ?? 0n } }
      : kind === 'claim' || kind === 'refund'
        ? { kind, keys: [(destination ?? '').slice(2, 58)] }
        : { kind };
  const tx = build(c, ctx, session.wallet, action);
  return {
    c,
    metadata,
    session,
    tx,
    slot: ctx.slot,
    ref: ctx.current?.ref,
    action,
    address: destination,
  };
}
export async function openReview(
  draft: string,
  fields: FormFields,
  name: WalletName,
  cutoff: string,
): Promise<Review> {
  const { title, abstract, motivation, rationale, authorName, surveyRef } = fields;
  const body = {
    title: title.trim(),
    abstract: abstract.trim(),
    motivation: motivation.trim(),
    rationale: rationale.trim(),
    references: fields.references
      .map(x => ({ label: x.label.trim(), uri: x.uri.trim() }))
      .filter(x => x.label && x.uri),
    surveyRef: surveyRef.trim() || undefined,
  };
  check(
    body.title &&
      body.abstract &&
      body.motivation &&
      body.rationale &&
      (!fields.signAsAuthor || authorName.trim()),
    'Complete the Info Action and author fields first.',
  );
  const cutoffSlot = 86400 + Math.floor((Date.parse(`${cutoff}Z`) - preprodMs(86400)) / 1000);
  check(
    Number.isSafeInteger(cutoffSlot) && preprodMs(cutoffSlot) > Date.now(),
    'Choose a future cutoff in this Preprod epoch.',
  );
  const session = await connect(name);
  const { api, wallet } = session;
  const verified = await request<{ verified: boolean }>('/api/cosponsor/wallet', wallet);
  check(verified.verified, 'Cannot verify this wallet on Preprod.');
  let author: { name: string; keyHex: string; signatureHex: string } | undefined;
  if (fields.signAsAuthor) {
    const { bodyHash } = await request<{ bodyHash: string }>(
      '/api/gov-action/metadata/prepare',
      body,
    );
    const [reward] = await api.getRewardAddresses();
    check(
      /^e0[0-9a-f]{56}$/.test(reward) && HASH.test(bodyHash),
      'Expected a Preprod staking key and metadata hash.',
    );
    await sameWallet(session);
    const sig = await api.signData(reward, bodyHash);
    author = { name: authorName.trim(), keyHex: sig.key, signatureHex: sig.signature };
  }
  const { anchorHash, anchorUrl } = await request<{ anchorHash: string; anchorUrl: string }>(
    '/api/gov-action/metadata',
    { ...body, author },
  );
  check(HASH.test(anchorHash), 'Invalid metadata hash.');
  const result = await request<{
    metadata: string;
    params: unknown;
    slot: number;
    url: string;
    fundingPaused?: boolean;
  }>(`/api/cosponsor/head?hash=${anchorHash}`);
  check(!result.fundingPaused, 'New funding is paused.');
  const params = paramsSchema.parse(result.params);
  assertFresh(result.slot);
  check(
    cutoffSlot > result.slot && cutoffSlot <= epochStart(params.epoch_no + 1),
    'Cutoff must be within this Preprod epoch.',
  );
  const c = freeze(
    params,
    wallet.funds.ref,
    draft,
    result.url,
    result.metadata,
    cutoffSlot,
    newNonce(),
  );
  plausible(c.s);
  check(
    c.s.anchorHash === anchorHash && c.s.anchorUrl === anchorUrl,
    'The published metadata changed.',
  );
  metadataSchema.parse(JSON.parse(result.metadata));
  const action = { kind: 'create' } as const;
  const tx = build(
    c,
    { slot: result.slot, params, registered: false, rewards: 0n },
    wallet,
    action,
  );
  return { c, metadata: result.metadata, session, tx, action, slot: result.slot };
}
export function sign(review: Review, onPending: (p: Pending) => void) {
  const { session, c, action, tx, slot, address } = review;
  return signAndRelay(
    session,
    c.id,
    tx,
    slot,
    async () => {
      const result = await request<{ txId: string; fundingPaused?: boolean }>(
        '/api/cosponsor/evaluate',
        {
          snapshot: c.s,
          wallet: session.wallet,
          slot,
          kind: action.kind,
          txId: tx.txId,
          address,
          amount: action.kind === 'pledge' ? action.credit.amount : undefined,
        },
      );
      if (action.kind === 'create' || action.kind === 'pledge')
        check(!result.fundingPaused, 'New funding is paused.');
      return result.txId;
    },
    window.localStorage,
    onPending,
  );
}
