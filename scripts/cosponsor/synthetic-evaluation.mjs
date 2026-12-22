// Use synthetic UTxOs, locked credits and reward balances. No signing or relay.
import { localBudget } from './local-budget.mjs';
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { mapOgmiosEvaluation } from '../../src/lib/governance/evaluateContract.ts';
import { encodeBech32 } from '../../src/lib/crypto/bech32.ts';
import { hexToBytes as bytes, bytesToHex as hex } from '../../src/lib/crypto/hex.ts';
import {
  CAP,
  initial,
  keyOf,
  locked,
  datum,
  digest,
  utf8,
} from '../../src/lib/cosponsor/campaign.ts';
import { paramsSchema, verifyEvaluation } from '../../src/lib/cosponsor/builder.ts';

export async function runExamples({
  network,
  endpoint,
  api,
  readHead,
  epochStart,
  makeCampaign,
  build,
  details = () => ({}),
}) {
  const { values } = parseArgs({
    options: {
      synthetic: { type: 'boolean' },
      replay: { type: 'boolean' },
      record: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || (!values.synthetic && !values.replay && !values.record)) {
    console.log(
      `Use --synthetic to evaluate unsigned examples with fabricated inputs on public ${network} Koios or --replay to verify recorded budgets and transaction IDs offline. No transactions are submitted.`,
    );
    return;
  }
  assert(
    Boolean(values.synthetic) !== Boolean(values.replay) && (!values.record || values.synthetic),
    'Choose either --replay or --synthetic [--record].',
  );
  const dir = `cosponsor/evidence/${network.toLowerCase()}`;
  const path = `${dir}-evaluation.json`;
  const pinned = paramsSchema.parse(JSON.parse(readFileSync(`${dir}.json`, 'utf8'))[0]);
  const replay = values.replay ? JSON.parse(readFileSync(path, 'utf8')) : null;
  const { params, slot, tip } = replay
    ? { params: pinned, slot: replay.tip.abs_slot, tip: replay.tip }
    : await readHead();
  assert.equal(params.epoch_no, tip.epoch_no);
  assert(
    slot >= epochStart(params.epoch_no) && slot < epochStart(params.epoch_no + 1),
    'Inconsistent testnet epoch and tip.',
  );
  const epoch = params.epoch_no;
  const ref = byte => `${byte.repeat(32)}#0`;
  const addr = i => `00${i.toString(16).padStart(2, '0').repeat(28)}${'88'.repeat(28)}`;
  const destination = i => encodeBech32('addr_test', bytes(addr(i)));
  const wallet = {
    funds: { ref: ref('12'), address: addr(1), amount: 10000000000n },
    collateral: { ref: ref('ef'), address: addr(209), amount: 10000000n },
    change: addr(1),
  };
  const mk = (e, cutoff) =>
    makeCampaign(
      { ...params, epoch_no: e },
      wallet.funds.ref,
      'synthetic',
      `ipfs://${'a'.repeat(121)}`,
      '{"synthetic":true}',
      cutoff,
    );
  const c = mk(epoch, Math.min(slot + 600, epochStart(epoch + 1)));
  const amount = BigInt(params.gov_action_deposit);
  assert(amount % BigInt(CAP) === 0n && amount <= wallet.funds.amount);
  const credits = Array.from({ length: CAP }, (_, i) => ({
    address: addr(i + 1),
    amount: amount / BigInt(CAP),
  }));
  const full = { ...initial(), credits };
  const results = [];
  const asInput = (ref, address, amount) => ({
    transaction: { id: ref.slice(0, 64) },
    index: 0,
    address,
    value: { ada: { lovelace: Number(amount) } },
  });
  async function remote(campaign, current, tx) {
    const state = current?.state;
    const additionalUtxo = [
      asInput(wallet.funds.ref, destination(1), wallet.funds.amount),
      asInput(wallet.collateral.ref, destination(209), wallet.collateral.amount),
    ];
    if (current) {
      const o = asInput(current.ref, campaign.address, locked(campaign.s, state));
      o.value[campaign.id] = { '': 1 };
      o.datum = hex(datum(state));
      additionalUtxo.push(o);
    }
    const result = mapOgmiosEvaluation(
      await api('ogmios', {
        jsonrpc: '2.0',
        method: 'evaluateTransaction',
        id: null,
        params: { transaction: { cbor: tx.unsigned }, additionalUtxo },
      }),
    );
    assert(result?.redeemers, 'No valid execution budget from the public testnet evaluator.');
    return result.redeemers.map(e => ({
      tag: e.redeemer_tag,
      index: e.redeemer_index,
      mem: Number(e.ex_units.mem),
      steps: Number(e.ex_units.steps),
    }));
  }
  async function evaluate(campaign, state, action, rewards = 0n) {
    const current = state && { ref: ref('99'), state };
    const tx = build(
      campaign,
      { params, current, slot, rewards, registered: !!state },
      wallet,
      action,
    );
    const measured = replay
      ? replay.results[results.length].measured
      : await remote(campaign, current, tx);
    verifyEvaluation(tx, measured);
    const ordered = rows =>
      rows.toSorted((x, y) => x.tag.localeCompare(y.tag) || x.index - y.index);
    assert.deepEqual(
      ordered(localBudget(campaign, current, params, wallet, tx)),
      ordered(measured),
      `${network} ${action.kind} measured costs disagree with local phase-two execution.`,
    );
    results.push({
      kind: action.kind,
      campaign: campaign.id,
      unsignedBodyHash: tx.txId,
      fee: Number(tx.fee),
      signedSizeUpperBound: tx.signedSize,
      measured,
    });
    console.log(action.kind, measured);
    return tx.next;
  }

  await evaluate(c, undefined, { kind: 'create' });
  await evaluate(c, { ...full, credits: credits.slice(1) }, { kind: 'pledge', credit: credits[0] });
  await evaluate(c, full, { kind: 'submit' });
  const pastEpoch = epoch - params.gov_action_lifetime - 3;
  const past = mk(pastEpoch, epochStart(pastEpoch + 1));
  const submitted = { ...full, stage: 'Submitted', integrity: 'cc'.repeat(32) };
  const returned = await evaluate(past, submitted, { kind: 'collect-return' }, amount);
  await evaluate(past, returned, {
    kind: 'claim',
    keys: credits.slice(0, 40).map(x => keyOf(x.address)),
  });
  await evaluate(past, full, { kind: 'refund', keys: [keyOf(addr(CAP))] });
  const evidence = {
    scope: `Public ${network} phase-two evaluation of synthetic inputs only. No signing, submission, confirmations or real deposit return.`,
    ...details(c),
    endpoint,
    tip,
    templateHash: c.templateHash,
    paramsDigest: digest(utf8(JSON.stringify(params))),
    results,
  };

  if (replay) {
    assert.deepEqual(
      evidence,
      replay,
      'Reconstructed transaction or pinned parameters differ from public evaluator evidence.',
    );
    console.log(
      'Local phase-two execution matched the public measurements, transaction IDs and fees.',
    );
  } else if (values.record) {
    assert.deepEqual(
      params,
      pinned,
      'Review updated protocol parameters and re-run bounds before replacing the evidence.',
    );
    writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`);
  }
}
