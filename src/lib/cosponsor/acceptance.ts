// Read-only collection for the release reviewer. All amounts are lovelace.
// No signing, submission, D1 access or deployment decision belongs here.
import { z } from 'zod';
import { hexToBytes } from '../crypto/hex.js';
import { check, digest, epochOf, keyOf, readDatum, type Campaign } from './campaign.js';
import { paramsSchema } from './builder.js';
import { readChain, type Koios } from './chain.js';

const epoch = z.number().int().nonnegative();
async function proposalEvidence(api: Koios, c: Campaign, hash: string) {
  const { s } = c;
  const [proposal] = z
    .array(
      z.object({
        proposal_tx_hash: z.literal(hash),
        proposal_index: z.literal(0),
        proposal_type: z.literal('InfoAction'),
        proposed_epoch: epoch.min(s.epoch).max(epochOf(s.cutoffSlot - 1)),
        dropped_epoch: epoch,
        expired_epoch: epoch.nullable(),
        enacted_epoch: epoch.nullable(),
        meta_hash: z.literal(s.anchorHash),
        meta_url: z.literal(s.anchorUrl),
        return_address: z.literal(c.reward),
        deposit: z.literal(s.target),
      }),
    )
    .length(1)
    .parse(await api(`proposal_list?proposal_tx_hash=eq.${hash}&proposal_index=eq.0`));
  check(
    proposal.expired_epoch !== null || proposal.enacted_epoch !== null,
    'Missing ledger outcome.',
  );
  const [account] = z
    .array(
      z.object({
        stake_address: z.literal(c.reward),
        rewards: z.array(
          z.object({
            type: z.string(),
            amount: z.string(),
            spendable_epoch: epoch,
            earned_epoch: epoch,
          }),
        ),
      }),
    )
    .length(1)
    .parse(await api('account_rewards', { _stake_addresses: [c.reward] }));
  const refunds = account.rewards.filter(
    x =>
      x.type === 'proposal_refund' &&
      x.amount === s.target &&
      x.spendable_epoch === proposal.dropped_epoch,
  );
  check(
    refunds.length === 1,
    'Missing or ambiguous ledger deposit return. Inspect the node history.',
  );
  return { proposal, credit: refunds[0] };
}

export async function collectEvidence(
  api: Koios,
  c: Campaign,
  metadata: Uint8Array,
  mode: 'submitted' | 'refunded',
  standalone?: unknown,
) {
  check(digest(metadata) === c.s.anchorHash, 'Provide the exact frozen metadata bytes.');
  const view = await readChain(c, api);
  const state = readDatum(hexToBytes(view.current.datum), c.s);
  const history = view.history;
  const submitted = history.filter(x => x.stage === 'Submitted');
  const collections = history.filter(x => x.withdrawn !== '0');
  const payments = history.filter(x => x.paid.length);
  const credited = history.flatMap(e => e.credited).reduce((a, x) => a + BigInt(x.amount), 0n);
  const paid = payments.flatMap(x => x.paid);
  const repaid = paid.reduce((a, x) => a + BigInt(x.amount), 0n);
  check(
    state.stage === 'Closed' &&
      !state.credits.length &&
      payments.length >= 2 &&
      new Set(paid.map(x => keyOf(x.address))).size >= 2,
    'Expected a closed campaign with at least two payments and payout keys.',
  );
  check(
    credited === BigInt(c.s.target) && repaid === credited,
    'Campaign was not fully funded and reconciled.',
  );
  const [params] = z
    .array(paramsSchema)
    .length(1)
    .parse(await api(`epoch_params?_epoch_no=${c.s.epoch}`));
  check(
    params.epoch_no === c.s.epoch &&
      params.gov_action_deposit === c.s.target &&
      params.gov_action_lifetime === c.s.lifetime,
    'Wrong historical parameters.',
  );
  let returnEvidence: Awaited<ReturnType<typeof proposalEvidence>> | undefined;
  let standaloneClaim:
    | { transaction: string; fee: string; payouts: { address: string; amount: string }[] }
    | undefined;
  if (mode === 'submitted') {
    check(
      submitted.length === 1 && collections.length === 1,
      'Missing unique submission or collection.',
    );
    returnEvidence = await proposalEvidence(api, c, submitted[0].hash);
    const preview = z
      .object({
        network: z.literal('preprod'),
        magic: z.literal(1),
        campaign: z.literal(c.id),
        operation: z.literal('claim'),
        transaction: z.string(),
        fee: z.string(),
        payouts: z.array(z.object({ address: z.string(), amount: z.string() })).length(1),
      })
      .parse(standalone);
    const match = payments.find(x => x.hash === preview.transaction);
    check(
      match?.fee === preview.fee &&
        match.paid.length === 1 &&
        match.paid[0].address === preview.payouts[0].address &&
        match.paid[0].amount === preview.payouts[0].amount,
      'Standalone claim preview does not match the confirmed transaction.',
    );
    standaloneClaim = preview;
  } else {
    check(
      !submitted.length && !collections.length && view.slot >= c.s.cutoffSlot,
      'Expected a fully funded, unsubmitted campaign after cutoff.',
    );
  }
  const [confirmation] = z
    .array(
      z.object({ tx_hash: z.literal(history.at(-1)!.hash), num_confirmations: epoch.positive() }),
    )
    .length(1)
    .parse(await api('tx_status', { _tx_hashes: [history.at(-1)!.hash] }));
  const excessRewards = collections.length ? BigInt(collections[0].withdrawn) - credited : 0n;
  return {
    mode,
    script: c.id,
    templateHash: c.templateHash,
    returnAccount: c.reward,
    snapshot: c.s,
    procedureHex: c.procedureHex,
    observedTip: view.tip,
    confirmation,
    returnEvidence,
    standaloneClaim,
    history,
    settlement: {
      credited: String(credited),
      principalRepaid: String(repaid),
      outstanding: '0',
      networkFees: String(history.reduce((a, x) => a + BigInt(x.fee), 0n)),
      payoutTopUps: String(history.reduce((a, x) => a + BigInt(x.payoutTopUp), 0n)),
      retainedReserve: c.s.reserve,
      registration: params.key_deposit,
      excessRewards: String(excessRewards),
      permanentTopUps: String(state.excess - excessRewards),
      remainingAccountRewards: view.rewards,
    },
  };
}
