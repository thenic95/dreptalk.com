import { CBOR, Transaction } from '@evolution-sdk/evolution';
import { z } from 'zod';
import { bytesToHex as hex, hexToBytes as bytes } from '../crypto/hex.js';
import { encodeBech32 } from '../crypto/bech32.js';
import {
  ADDRESS,
  HASH,
  REF,
  RESERVE,
  campaign,
  check,
  datum,
  digest,
  encode,
  epochStart,
  locked,
  lovelace,
  minimumPledge,
  preprodMs,
  readDatum,
  total,
  keyOf,
  transition,
  utf8,
  type Campaign,
  type Snapshot,
  type State,
} from './campaign.js';
import { paramsSchema, type Context, type Coin, type Current, type Parameters } from './builder.js';

export const json = (data: unknown) =>
  JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
export function freeze(
  params: Parameters,
  seed: string,
  draft: string,
  url: string,
  metadata: string,
  cutoffSlot: number,
  nonce?: string,
) {
  return campaign({
    version: '0.2.0',
    network: 'preprod',
    magic: 1,
    action: 'InfoAction',
    draft,
    seed,
    anchorUrl: url,
    anchorHash: digest(utf8(metadata)),
    epoch: params.epoch_no,
    lifetime: params.gov_action_lifetime,
    cutoffSlot,
    cutoffMs: preprodMs(cutoffSlot),
    earliestReturnMs: preprodMs(epochStart(params.epoch_no + params.gov_action_lifetime + 2)),
    target: params.gov_action_deposit,
    reserve: String(RESERVE),
    minimum: String(minimumPledge(params.gov_action_deposit)),
    ...(nonce === undefined ? {} : { nonce }),
  });
}
export const newNonce = () => hex(crypto.getRandomValues(new Uint8Array(16)));
export function event(c: Campaign, hash: string, raw: string) {
  const tx = bytes(raw);
  const original = Transaction.extractBodyBytes(tx);
  check(digest(original) === hash, 'Confirmed transaction hash mismatch.');
  const body = CBOR.fromCBORBytes(original);
  const decoded = CBOR.fromCBORBytes(tx);
  check(
    body instanceof Map && Array.isArray(decoded) && decoded[2] === true,
    'Invalid transaction.',
  );
  const outs = body.get(1n);
  check(Array.isArray(outs), 'Missing transaction outputs.');
  const matches: Current[] = [];
  for (const [i, out] of outs.entries()) {
    if (
      !(out instanceof Map) ||
      !(out.get(0n) instanceof Uint8Array) ||
      hex(out.get(0n)) !== `70${c.id}`
    )
      continue;
    const value = out.get(1n);
    if (!Array.isArray(value) || !(value[1] instanceof Map)) continue;
    const policy = [...value[1]].find(([k]) => hex(k) === c.id);
    if (!policy) continue;
    const tokens = [...policy[1]];
    check(
      value[1].size === 1 &&
        tokens.length === 1 &&
        tokens[0][0].length === 0 &&
        tokens[0][1] === 1n,
      'Invalid campaign NFT.',
    );
    const d = out.get(2n);
    check(d?.[0] === 1n && d[1].tag === 24, 'Missing inline datum.');
    const state = readDatum(d[1].value, c.s);
    check(locked(c.s, state) === value[0], 'Unreconciled script value.');
    matches.push({ ref: `${hash}#${i}`, state });
  }
  check(matches.length === 1, 'Missing or ambiguous campaign state.');
  const result = matches[0];
  const proposals = body.get(20n);
  if (result.state.stage === 'Submitted') {
    check(
      proposals?.tag === 258 &&
        proposals.value.length === 1 &&
        hex(encode(proposals.value[0])) === c.procedureHex,
      'Confirmed proposal does not match the funded action.',
    );
  } else check(!proposals, 'Unexpected proposal.');
  const inputs = body.get(0n);
  const refs: string[] = (inputs.value ?? inputs).map(
    ([id, index]: [Uint8Array, bigint]) => `${hex(id)}#${index}`,
  );
  check(!body.has(15n) || body.get(15n) === 0n, 'Wrong transaction network.');
  const { stage, credits } = result.state;
  if (stage === 'Funding' || stage === 'Submitted') {
    const ttl = body.get(3n);
    check(
      typeof ttl === 'bigint' && ttl <= BigInt(c.s.cutoffSlot),
      'Missing or late campaign deadline.',
    );
  }
  if (stage === 'Funding' && !credits.length) {
    const certificates = body.get(4n);
    const list = certificates?.value ?? certificates;
    const [cert] = list ?? [];
    check(
      list?.length === 1 &&
        (cert[0] === 0n || cert[0] === 7n) &&
        cert[1][0] === 1n &&
        hex(cert[1][1]) === c.id,
      'Missing campaign stake registration.',
    );
  }
  if (stage === 'Submitted') {
    const hash = body.get(11n);
    check(
      hash instanceof Uint8Array && hex(hash) === result.state.integrity,
      'Script integrity mismatch.',
    );
  }
  const withdrawals = body.get(5n);
  let withdrawn = 0n;
  if (withdrawals) {
    check(withdrawals instanceof Map && withdrawals.size === 1, 'Unexpected withdrawal.');
    const [[account, value]] = withdrawals;
    check(
      stage === 'Returned' &&
        hex(account) === `f0${c.id}` &&
        typeof value === 'bigint' &&
        value >= BigInt(c.s.target),
      'Invalid deposit collection.',
    );
    withdrawn = value;
  }
  const fee = body.get(2n);
  check(typeof fee === 'bigint' && fee > 0n, 'Missing network fee.');
  return { ...result, refs, hash, fee: String(fee), withdrawn, outs };
}
export type Event = ReturnType<typeof event>;
export function reconcile(c: Campaign, events: Event[], latest: string) {
  const byRef = new Map(events.map(e => [e.ref, e]));
  check(byRef.size === events.length, 'Duplicate indexed event.');
  const history: Event[] = [];
  let cursor = byRef.get(latest);
  while (cursor) {
    history.push(cursor);
    byRef.delete(cursor.ref);
    const parents = cursor.refs.filter(r => byRef.has(r));
    check(parents.length <= 1, 'Ambiguous transaction lineage.');
    cursor = byRef.get(parents[0]);
  }
  const first = history.at(-1);
  check(
    first &&
      !byRef.size &&
      first.refs.includes(c.s.seed) &&
      first.state.stage === 'Funding' &&
      !first.state.credits.length,
    'Incomplete or rolled-back campaign history.',
  );
  history.reverse();
  for (let i = 1; i < history.length; i++) verifyStep(c.s, history[i - 1].state, history[i]);
  return history;
}

// Anyone can pay a claim or refund with their own builder. The ledger accepts
// plain ADA as `amount` or as `[amount, {}]`, so both must be readable here.
function payment(output: unknown) {
  const fields =
    output instanceof Map && output.size === 2 ? [output.get(0n), output.get(1n)] : output;
  check(Array.isArray(fields) && fields.length === 2, 'Missing dedicated payout.');
  const [address, value] = fields;
  const amount =
    Array.isArray(value) && value.length === 2 && value[1] instanceof Map && !value[1].size
      ? value[0]
      : value;
  check(
    address instanceof Uint8Array && typeof amount === 'bigint',
    'Missing dedicated payout.',
  );
  return { address: hex(address), amount };
}

// Reconcile the actual outputs with each removed credit. Replaying a legal
// state change alone cannot identify where the ledger sent the ADA.
function verifyStep(s: Snapshot, old: State, e: Event) {
  const { state, outs } = e;
  let next: State;
  if (state.stage === 'Funding') {
    const increases = state.credits.flatMap(x => {
      const prior = old.credits.find(y => y.address === x.address)?.amount ?? 0n;
      return x.amount > prior ? [{ address: x.address, amount: x.amount - prior }] : [];
    });
    check(increases.length === 1, 'Ambiguous pledge.');
    next = transition(s, old, { kind: 'pledge', credit: increases[0] }, s.cutoffMs - 1, 0n);
  } else if (state.stage === 'Submitted') {
    next = transition(s, old, { kind: 'submit' }, s.cutoffMs - 1, 0n);
    next.integrity = state.integrity;
  } else if (e.withdrawn) {
    next = transition(s, old, { kind: 'collect-return' }, s.earliestReturnMs, e.withdrawn);
  } else {
    const paid = old.credits.filter(x => !state.credits.some(y => x.address === y.address));
    next = transition(
      s,
      old,
      {
        kind: old.stage === 'Returned' ? 'claim' : 'refund',
        keys: paid.map(x => keyOf(x.address)),
      },
      s.cutoffMs,
      0n,
    );
    check(e.ref.endsWith('#0') && outs.length === paid.length + 2, 'Invalid payout layout.');
    for (const [i, credit] of paid.entries()) {
      const output = payment(outs[i + 1]);
      check(
        output.address === credit.address && output.amount >= credit.amount,
        'Confirmed payout does not cover the recorded address and amount.',
      );
    }
  }
  check(
    next.excess <= state.excess &&
      hex(datum({ ...next, excess: state.excess })) === hex(datum(state)),
    'Inconsistent confirmed campaign accounting.',
  );
}

export function phase(s: Snapshot, state: State, slot: number) {
  switch (state.stage) {
    case 'Closed':
      return 'Closed';
    case 'Funding':
      if (preprodMs(slot) >= s.cutoffMs) return state.credits.length ? 'Refundable' : 'Closed';
      return total(state) === BigInt(s.target) ? 'Funded' : 'Funding';
    case 'Refunding':
      return 'Refundable';
    case 'Submitted':
      return 'Awaiting ledger return';
    case 'Returned':
      return 'Claimable';
  }
}
// Validity end of the confirmed submission. At most a few minutes after it, so
// close to an epoch boundary the return date derived from it can be one epoch
// late, never early.
export function submissionTtl(raw: string) {
  const body = CBOR.fromCBORBytes(Transaction.extractBodyBytes(bytes(raw)));
  const ttl = body instanceof Map ? body.get(3n) : undefined;
  check(typeof ttl === 'bigint', 'Invalid submission.');
  return Number(ttl);
}
export function historyView(events: Event[]) {
  return events.map(({ ref, state, hash, fee, withdrawn }, index) => {
    const previous = events[index - 1]?.state;
    const credited = state.credits.flatMap(x => {
      const delta = x.amount - (previous?.credits.find(y => y.address === x.address)?.amount ?? 0n);
      return delta > 0n ? [{ address: x.address, amount: delta.toString() }] : [];
    });
    const paid = (previous?.credits ?? [])
      .filter(x => !state.credits.some(y => y.address === x.address))
      .map(x => ({ ...x, amount: String(x.amount) }));
    const payoutTopUp = paid.reduce(
      (sum, x, i) => sum + payment(events[index].outs[i + 1]).amount - BigInt(x.amount),
      0n,
    );
    return {
      ref,
      hash,
      fee,
      credited,
      paid,
      stage: state.stage,
      withdrawn: String(withdrawn),
      payoutTopUp: String(payoutTopUp),
    };
  });
}
export type RecordView = ReturnType<typeof historyView>[number];

export const receiptSchema = z.strictObject({
  campaignId: z.string().regex(/^[a-f0-9]{56}$/),
  address: z.string().regex(ADDRESS),
  txId: z.string().regex(HASH),
  amount: lovelace,
});
export type Receipt = z.infer<typeof receiptSchema>;
export function bundle(c: Campaign, receipt?: Receipt) {
  return {
    format: 'dreptalk-cosponsor-1',
    snapshot: c.s,
    campaignId: c.id,
    address: c.address,
    returnAccount: c.reward,
    script: c.code,
    templateHash: c.templateHash,
    procedureHex: c.procedureHex,
    receipt,
    instructions:
      'Match campaignId to the script on your confirmed Preprod pledge. With the verified recovery tool, run node recover.mjs inspect --bundle receipt.json then node recover.mjs recover --bundle receipt.json --wallet wallet.json --out unsigned.tx. Set --kupo and --ogmios to independent chain sources and --socket to a Preprod node socket if required. Without a receipt use --address with the original raw payment address in hex. Wallet JSON contains change (address hex), funds and collateral (each ref txid#index, address hex and amount in decimal lovelace as strings). Use separate pure ADA inputs. Check the fee, change, fixed payouts and script before signing externally. If recovery collects a ledger return, wait for confirmation, refresh fee inputs and run again for a claim. This public file conveys no payment rights. The recorded payment address receives the whole outstanding balance for its key.',
  };
}
// Only the disposable local ledger passes another snapshot reader.
export function restore(input: unknown, open: (snapshot: unknown) => Campaign = campaign) {
  // Strict: `verify` vouches for the whole file, so an added field must not pass.
  const b = z
    .strictObject({
      format: z.literal('dreptalk-cosponsor-1'),
      snapshot: z.unknown(),
      campaignId: z.string(),
      address: z.string(),
      returnAccount: z.string(),
      script: z.string(),
      templateHash: z.string(),
      procedureHex: z.string(),
      receipt: receiptSchema.optional(),
      instructions: z.string(),
    })
    .parse(input);
  const c = open(b.snapshot);
  check(
    c.id === b.campaignId &&
      c.address === b.address &&
      c.reward === b.returnAccount &&
      c.code === b.script &&
      c.templateHash === b.templateHash &&
      c.procedureHex === b.procedureHex &&
      (!b.receipt || b.receipt.campaignId === c.id) &&
      b.instructions === bundle(c).instructions,
    'Recovery script or snapshot mismatch.',
  );
  return { c, receipt: b.receipt };
}

const tipSchema = z.object({
  abs_slot: z.number().int(),
  epoch_no: z.number().int(),
  hash: z.string().regex(HASH),
  block_height: z.number().int(),
});
const refSchema = z.object({
  tx_hash: z.string().regex(HASH),
  tx_index: z.number().int().nonnegative(),
});
export const coinSchema = z.strictObject({
  ref: z.string().regex(REF),
  address: z.string().regex(ADDRESS),
  amount: lovelace.transform(BigInt),
});
export const walletSchema = z.strictObject({
  change: z.string().regex(ADDRESS),
  funds: coinSchema,
  collateral: coinSchema,
});
// The lag is the device clock minus the chain time, so a wrong clock fails
// here too. Say so, or users keep refreshing a source that is fine.
export function assertFresh(slot: number, now = Date.now()) {
  const lag = now - preprodMs(slot);
  check(
    lag >= -30000 && lag <= 180000,
    'Preprod index is stale, the network is wrong or this device’s clock is off. Check the clock, then refresh.',
  );
}
export type Koios = (path: string, body?: unknown) => Promise<unknown>;
export function koios(base: string, token?: string): Koios {
  const server = new URL(base);
  check(
    (server.origin === 'https://preprod.koios.rest' && server.pathname === '/api/v1') ||
      ['localhost', '127.0.0.1'].includes(server.hostname),
    'Preprod only.',
  );
  return async (path, body) => {
    const res = await fetch(`${base}/${path}`, {
      method: body ? 'POST' : 'GET',
      body: body ? json(body) : undefined,
      // Workers support manual redirects. A 3xx fails the res.ok check below.
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(15000),
    });
    check(res.ok, `Preprod chain data unavailable (${res.status}).`);
    return res.json();
  };
}
export async function head(api: Koios) {
  const [tips, params] = await Promise.all([api('tip'), api('epoch_params?limit=1')]);
  const [tip] = z.array(tipSchema).length(1).parse(tips);
  const [p] = z.array(paramsSchema).length(1).parse(params);
  check(
    p.epoch_no === tip.epoch_no &&
      tip.abs_slot >= epochStart(p.epoch_no) &&
      tip.abs_slot < epochStart(p.epoch_no + 1),
    'Inconsistent epoch data.',
  );
  assertFresh(tip.abs_slot);
  return { slot: tip.abs_slot, params: p, tip };
}

export async function verifyCoins(api: Koios, coins: Coin[]) {
  const rows = z
    .array(
      refSchema.extend({
        is_spent: z.boolean(),
        address: z.string(),
        value: lovelace,
        asset_list: z.array(z.unknown()).nullable(),
        datum_hash: z.nullable(z.string()),
        reference_script: z.nullable(z.unknown()),
      }),
    )
    .parse(await api('utxo_info', { _utxo_refs: coins.map(x => x.ref), _extended: true }));
  for (const coin of coins) {
    const row = rows.find(x => `${x.tx_hash}#${x.tx_index}` === coin.ref);
    check(
      row &&
        !row.is_spent &&
        !row.asset_list?.length &&
        !row.datum_hash &&
        !row.reference_script &&
        BigInt(row.value) === coin.amount &&
        row.address === encodeBech32('addr_test', bytes(coin.address)),
      'Wallet input unavailable on Preprod or not pure ADA.',
    );
  }
}
// A missing projection or token alone is never permission to retry. An
// opening must consume its unique seed. Check that seed *after* reading a
// fresh tip and an empty token set to distinguish an expired opening from
// an indexer outage. The browser also compares the observed slot to its TTL.
export class UnconfirmedOpening extends Error {
  constructor(public readonly slot: number) {
    super('Opening transaction has not been confirmed.');
  }
}
export async function unspentSeed(c: Campaign, api: Koios) {
  const [row] = z
    .array(refSchema.extend({ is_spent: z.boolean() }))
    .length(1)
    .parse(await api('utxo_info', { _utxo_refs: [c.s.seed], _extended: true }));
  return !row.is_spent && `${row.tx_hash}#${row.tx_index}` === c.s.seed;
}
export async function readChain(c: Campaign, api: Koios) {
  const [h, utxos, accounts] = await Promise.all([
    head(api),
    api('asset_utxos', { _asset_list: [[c.id, '']], _extended: true }),
    api('account_info', { _stake_addresses: [c.reward] }),
  ]);
  if (Array.isArray(utxos) && !utxos.length) throw new UnconfirmedOpening(h.slot);
  const [u] = z
    .array(refSchema.extend({ address: z.string(), value: lovelace, is_spent: z.boolean() }))
    .length(1)
    .parse(utxos);
  check(!u.is_spent && u.address === c.address, 'Current script mismatch.');
  const [account] = z
    .array(
      z.object({
        status: z.literal('registered'),
        stake_address: z.literal(c.reward),
        rewards_available: lovelace,
      }),
    )
    .length(1)
    .parse(accounts);
  const hashes: string[] = [];
  for (;;) {
    const rows = z
      .array(z.object({ tx_hash: z.string().regex(HASH) }))
      .parse(
        await api(
          'asset_txs?_asset_policy=' +
            c.id +
            '&_asset_name=&_history=true&limit=1000&offset=' +
            hashes.length,
        ),
      );
    hashes.push(...rows.map(r => r.tx_hash));
    if (rows.length < 1000) break;
    check(hashes.length < 10000, 'History exceeds hosted limit. Use standalone recovery.');
  }
  const events: Event[] = [];
  let submissionCbor: string | null = null;
  for (let i = 0; i < hashes.length; i += 25) {
    const batch = hashes.slice(i, i + 25);
    const raw = z
      .array(z.object({ tx_hash: z.string().regex(HASH), cbor: z.string() }))
      .length(batch.length)
      .parse(await api('tx_cbor', { _tx_hashes: batch }));
    for (const r of raw) {
      check(batch.includes(r.tx_hash), 'Unexpected indexed transaction.');
      const observed = event(c, r.tx_hash, r.cbor);
      if (observed.state.stage === 'Submitted') submissionCbor = r.cbor;
      events.push(observed);
    }
  }
  const latest = `${u.tx_hash}#${u.tx_index}`;
  const ordered = reconcile(c, events, latest);
  const current = ordered.at(-1)!;
  check(BigInt(u.value) === locked(c.s, current.state), 'UTxO value mismatch.');
  const ctx: Context = {
    slot: h.slot,
    params: h.params,
    current: { ref: latest, state: current.state },
    rewards: BigInt(account.rewards_available),
    registered: true,
  };
  return {
    tip: h.tip,
    params: h.params,
    slot: h.slot,
    rewards: ctx.rewards.toString(),
    current: { ref: latest, datum: hex(datum(current.state)) },
    history: historyView(ordered),
    submissionCbor,
  };
}
export type View = Awaited<ReturnType<typeof readChain>>;
export function context(c: Campaign, v: View): Context {
  assertFresh(v.slot);
  return {
    params: paramsSchema.parse(v.params),
    slot: v.slot,
    current: { ref: v.current.ref, state: readDatum(bytes(v.current.datum), c.s) },
    registered: true,
    rewards: BigInt(v.rewards),
  };
}
