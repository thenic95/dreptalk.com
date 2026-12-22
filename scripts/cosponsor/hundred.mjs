// One hundred contributors on the disposable ledger that devnet.mjs starts.
// Campaign A is funded over three epochs, submitted in the last one, returned
// and repaid. Campaign B fills up as well, is never submitted and refunds.
import { strict as assert } from 'node:assert';
import { checkHundred } from './check-ledger.mjs';
import { CAP, keyOf, readDatum, locked, total } from '../../src/lib/cosponsor/campaign.ts';
import { bundle, event, historyView, json, reconcile } from '../../src/lib/cosponsor/chain.ts';
import { buildAt } from '../../src/lib/cosponsor/builder.ts';
import { hexToBytes as bytes } from '../../src/lib/crypto/hex.ts';

const MINIMUM = 10000000n; // one hundredth of the 1,000 test ADA deposit
const SPENT = /BadInputsUTxO|BadInputs|UnknownTxIns|unknown inputs/;
const EARLY = /OutsideValidityInterval/;

export async function rehearse(net) {
  const { wallets, open, relay, query, until, waitForSlot, clock, params, validity } = net;
  const { independent, record, recover, inclusion, epochSlots } = net;
  const tip = () => query('tip').slot;
  const epochOf = slot => Math.floor(slot / epochSlots);
  const state = pool => pool.current?.state;

  function make(pool, action, i, { rewards = 0n, slot = tip() } = {}) {
    const context = {
      params: { ...params, epoch_no: epochOf(slot) },
      slot,
      current: pool.current,
      registered: !!pool.current,
      rewards,
    };
    return buildAt(pool.c, context, wallets[i], action, clock(slot), undefined, validity);
  }
  // Relay without waiting for a block. The next contributor builds on the
  // state in the mempool, as wallets do that react to a pending pledge.
  function push(pool, tx, i, kind) {
    const signed = relay(tx.unsigned, [i + 1], tx.txId);
    const observed = event(pool.c, tx.txId, signed);
    assert.deepEqual(observed.state, tx.next);
    pool.events.push(observed);
    pool.evidence.transactions.push({
      kind,
      hash: tx.txId,
      fee: Number(tx.fee),
      signedBytes: signed.length / 2,
      principal: Number(tx.contribution),
      creditedAddress: kind === 'pledge' ? wallets[i].change : undefined,
      paid: tx.payouts.map(x => Number(x.amount)),
      payoutAddresses: tx.payouts.map(x => x.address),
    });
    pool.current = { ref: `${tx.txId}#0`, state: tx.next };
    wallets[i].funds = {
      ...wallets[i].funds,
      ref: `${tx.txId}#${1 + tx.payouts.length}`,
      amount: tx.changeAmount,
    };
  }
  async function confirm(pool) {
    const { ref } = pool.current;
    const out = await until(() => query('utxo', '--tx-in', ref)[ref]);
    assert.equal(BigInt(out.value.lovelace), locked(pool.c.s, state(pool)));
    assert.equal(out.value[pool.c.id][''], 1);
    assert.deepEqual(readDatum(bytes(out.inlineDatumRaw), pool.c.s), state(pool));
  }
  const pledge = (i, amount = MINIMUM) => ({
    kind: 'pledge',
    credit: { address: wallets[i].change, amount },
  });
  function join(pool, i) {
    const tx = make(pool, pledge(i), i);
    push(pool, tx, i, 'pledge');
    pool.receipts[i] = {
      campaignId: pool.c.id,
      address: wallets[i].change,
      txId: tx.txId,
      amount: String(MINIMUM),
    };
  }
  // Several contributors sign against the same state. Exactly one gets in, the
  // others lose nothing and pledge again.
  async function rush(pool, indexes) {
    await confirm(pool);
    const drafts = indexes.map(i => make(pool, pledge(i), i));
    push(pool, drafts[0], indexes[0], 'pledge');
    pool.receipts[indexes[0]] = {
      campaignId: pool.c.id,
      address: wallets[indexes[0]].change,
      txId: drafts[0].txId,
      amount: String(MINIMUM),
    };
    for (const [k, i] of indexes.slice(1).entries())
      assert.throws(() => relay(drafts[k + 1].unsigned, [i + 1], drafts[k + 1].txId), SPENT);
    pool.evidence.rush = { together: indexes.length, refused: indexes.length - 1 };
    for (const i of indexes.slice(1)) join(pool, i);
  }
  const start = () => {
    const pool = { ...open(3), receipts: [] };
    push(pool, make(pool, { kind: 'create' }, 0), 0, 'create');
    return pool;
  };
  const range = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);

  // ---------- epoch 1 of the window
  await waitForSlot((epochOf(tip()) + 1) * epochSlots);
  const a = start();
  await confirm(a);
  const b = start();
  const first = a.c.s.epoch;
  assert.equal(b.c.s.epoch, first);
  assert.equal(a.c.s.cutoffSlot, (first + 3) * epochSlots);
  for (const i of range(0, 20)) join(a, i);
  await rush(a, range(20, 30));
  await confirm(a);
  assert.throws(() => make(a, pledge(50, MINIMUM - 1n), 50), /amount bounds/);
  assert.throws(
    () => make(a, { kind: 'refund', keys: [keyOf(wallets[0].change)] }, 0),
    /No payment/,
  );
  // A builder that ignores the cutoff still cannot withdraw before it.
  const early = make(a, { kind: 'refund', keys: [keyOf(wallets[0].change)] }, 0, {
    slot: a.c.s.cutoffSlot,
  });
  assert.throws(() => relay(early.unsigned, [1], early.txId), EARLY);
  a.evidence.earlyRefundRejected = true;
  console.log(
    `Epoch ${epochOf(tip())}: ${state(a).credits.length} contributors, early refund refused.`,
  );

  // Start the second campaign early, so that a slow machine keeps the epochs.
  for (const i of range(0, 50)) join(b, i);
  await confirm(b);

  // ---------- epoch 2 of the window
  await waitForSlot((first + 1) * epochSlots);
  for (const i of range(30, CAP - 1)) join(a, i);
  await confirm(a);
  console.log(`Epoch ${epochOf(tip())}: ${state(a).credits.length} contributors.`);
  for (const i of range(50, CAP)) join(b, i);
  await confirm(b);
  console.log(`Epoch ${epochOf(tip())}: second campaign funded by ${state(b).credits.length}.`);

  // ---------- epoch 3 of the window: two people want the last slot
  await waitForSlot((first + 2) * epochSlots);
  const last = make(a, pledge(CAP - 1), CAP - 1);
  const loser = make(a, pledge(CAP), CAP);
  push(a, last, CAP - 1, 'pledge');
  a.receipts[CAP - 1] = {
    campaignId: a.c.id,
    address: wallets[CAP - 1].change,
    txId: last.txId,
    amount: String(MINIMUM),
  };
  assert.throws(() => relay(loser.unsigned, [CAP + 1], loser.txId), SPENT);
  await confirm(a);
  assert.throws(() => make(a, pledge(CAP), CAP), /amount bounds/);
  a.evidence.lastSlotCompetitorRejected = true;
  assert.equal(state(a).credits.length, CAP);
  assert.equal(total(state(a)), BigInt(a.c.s.target));
  push(a, make(a, { kind: 'submit' }, 40), 40, 'submit');
  await confirm(a);
  const submitted = a.current.ref.slice(0, 64);
  const proposal = query('gov-state').proposals.find(p => p.actionId.txId === submitted);
  assert.equal(proposal.proposalProcedure.returnAddr.credential.scriptHash, a.c.id);
  assert.equal(proposal.proposalProcedure.deposit, Number(a.c.s.target));
  a.evidence.proposedIn = proposal.proposedIn;
  a.evidence.expiresAfter = proposal.expiresAfter;
  assert.equal(proposal.proposedIn, first + 2);
  console.log(`Epoch ${epochOf(tip())}: action submitted. Deposit held by the ledger.`);

  // ---------- after the cutoff: refunds of B
  await waitForSlot(b.c.s.cutoffSlot);
  async function repay(pool, kind) {
    const keys = indexes => indexes.map(i => keyOf(wallets[i].change));
    // The last contributor uses the recovery tool with only the receipt.
    const own = CAP - 1;
    const tx = await recover(pool, kind, own);
    push(pool, tx, own, kind);
    await confirm(pool);
    pool.evidence.recovered = tx.txId;
    const direct = await independent.inspect(pool.c);
    assert.deepEqual(direct.current, pool.current);
    for (const group of [range(0, 30), range(30, 60), range(60, 90), range(90, own)]) {
      push(pool, make(pool, { kind, keys: keys(group) }, group[0]), group[0], kind);
      await confirm(pool);
    }
    assert.equal(state(pool).stage, 'Closed');
  }
  await repay(b, 'refund');
  console.log(`Epoch ${epochOf(tip())}: ${CAP} refunds confirmed in five transactions.`);

  // ---------- the frozen date has passed, but the deposit is not back yet
  await waitForSlot((first + a.c.s.lifetime + 2) * epochSlots);
  assert(clock(tip()) >= a.c.s.earliestReturnMs);
  const balance = () =>
    BigInt(query('stake-address-info', '--address', a.c.reward)[0].rewardAccountBalance);
  assert.equal(balance(), 0n);
  const premature = make(a, { kind: 'collect-return' }, 41, { rewards: BigInt(a.c.s.target) });
  assert.throws(() => relay(premature.unsigned, [42], premature.txId), /Withdrawal/i);
  a.evidence.earlyCollectionRejected = true;

  // ---------- the real return
  await waitForSlot((first + 2 + a.c.s.lifetime + 2) * epochSlots);
  const returned = await until(() => balance() || null, 60);
  assert.equal(returned, BigInt(a.c.s.target));
  a.evidence.returnedIn = epochOf(tip());
  push(a, make(a, { kind: 'collect-return' }, 42, { rewards: returned }), 42, 'collect-return');
  await confirm(a);
  await repay(a, 'claim');
  console.log(`Epoch ${epochOf(tip())}: deposit returned and ${CAP} claims confirmed.`);

  for (const pool of [a, b]) {
    // The epoch comes from the block that holds each transaction.
    const slots = await inclusion(pool);
    for (const t of pool.evidence.transactions) t.epoch = epochOf(slots.get(t.hash));
    const events = historyView(reconcile(pool.c, pool.events, pool.current.ref));
    const sum = field => events.flatMap(e => e[field]).reduce((n, r) => n + Number(r.amount), 0);
    pool.evidence.settlement = {
      contributors: new Set(events.flatMap(e => e.credited).map(x => x.address)).size,
      credited: sum('credited'),
      paid: sum('paid'),
      retainedReserve: Number(locked(pool.c.s, state(pool))),
      payoutTopUps: events.reduce((n, e) => n + Number(e.payoutTopUp), 0),
      fees: events.reduce((n, e) => n + Number(e.fee), 0),
    };
  }
  checkHundred(record);
}

export const recoveryFiles = (pool, i, wallet) => ({
  'receipt.json': bundle(pool.c, pool.receipts[i]),
  'wallet.json': JSON.parse(json(wallet)),
});
