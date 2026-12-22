// Run the same independent settlement checks on a fresh development ledger
// and on the recorded assurance run. Expected amounts stay outside the builder.
import { strict as assert } from 'node:assert';
import blake from 'blakejs';

export function checkLedger(e, templateHash, maxTxBytes) {
  assert.equal(e.network, 'local');
  assert.equal(e.networkMagic, 42);
  assert.equal(e.protocol.major, 11);
  assert.equal(e.registrationDeposit, 2000000);
  assert.equal(e.lifetime, 1);
  assert.equal(e.deposit, 1000000000);
  assert.match(e.node, /^cardano-node 11\.2\.4\b/);
  assert.match(e.cli, /^cardano-cli 11\.7\.0\.0\b/);
  const slotMs = e.slotLength * 1000;
  assert((slotMs === 50 && e.epochLength === 200) || (slotMs === 100 && e.epochLength === 750));
  const when = slot => Date.parse(e.start) + slot * slotMs;
  assert.match(e.kupo, /^v2\.12\.0/);
  assert.match(e.ogmios, /^v7\.0\.0/);
  assert.equal(e.campaigns.length, 3);
  assert.equal(new Set(e.campaigns.map(c => c.campaign)).size, 3);
  for (const [index, c] of e.campaigns.entries()) {
    assert.equal(c.templateHash, templateHash);
    assert.equal(c.snapshot.anchorHash, blake.blake2bHex(Buffer.from(e.metadata), undefined, 32));
    const s = c.snapshot;
    assert.equal(s.network, e.network);
    assert.equal(s.magic, e.networkMagic);
    assert.equal(s.lifetime, e.lifetime);
    assert.equal(s.target, String(e.deposit));
    assert.equal(s.cutoffMs, when(s.cutoffSlot));
    assert(s.cutoffSlot > s.epoch * e.epochLength && s.cutoffSlot <= (s.epoch + 1) * e.epochLength);
    assert.equal(s.earliestReturnMs, when((s.epoch + e.lifetime + 2) * e.epochLength));
    const txs = c.transactions;
    const path =
      index === 0
        ? ['submit', 'collect-return', 'claim', 'claim', 'claim', 'claim']
        : ['refund', 'refund'];
    assert.deepEqual(
      txs.map(t => t.kind),
      ['create', ...Array(index === 0 ? 8 : 2).fill('pledge'), ...path],
    );
    for (const [i, t] of txs.entries()) {
      assert(Number.isSafeInteger(t.slot) && t.slot >= s.epoch * e.epochLength);
      if (i > 0) assert(t.slot > txs[i - 1].slot);
      if (['create', 'pledge', 'submit'].includes(t.kind)) assert(t.slot < s.cutoffSlot);
      if (t.kind === 'refund') assert(t.slot >= s.cutoffSlot);
      if (['collect-return', 'claim'].includes(t.kind)) assert(when(t.slot) >= s.earliestReturnMs);
    }
    const select = kind => txs.filter(t => t.kind === kind);
    const principal = txs.reduce((n, t) => n + t.principal, 0);
    const payments = txs.flatMap(t => t.paid);
    assert.equal(principal, index === 2 ? 255000000 : e.deposit);
    assert.deepEqual(
      txs
        .filter(t => t.principal)
        .map(t => t.principal)
        .sort((a, b) => a - b),
      payments.sort((a, b) => a - b),
    );
    const credits = select('pledge').map(t => [t.creditedAddress, t.principal]);
    const paid = txs.flatMap(t => t.paid.map((amount, i) => [t.payoutAddresses[i], amount]));
    assert.equal(new Set(credits.map(x => x[0])).size, credits.length);
    assert(credits.every(([address]) => /^(00[a-f0-9]{112}|60[a-f0-9]{56})$/.test(address)));
    assert.deepEqual(credits.sort(), paid.sort());
    assert(
      txs.filter(t => t.paid.length || t.kind === 'collect-return').every(t => t.directNodeCheck),
    );
    assert.equal(c.settlement.returnedToScript, index === 0 ? e.deposit : 0);
    assert.equal(c.settlement.payoutTopUps, 0);
    assert.equal(c.settlement.credited, principal);
    assert.equal(c.settlement.paid, principal);
    assert.equal(c.settlement.retainedReserve, 33000000);
    assert.equal(c.settlement.stage, 'Closed');
    assert.equal(
      c.settlement.separatelyPaidFees,
      txs.reduce((n, t) => n + t.fee, 0),
    );
    assert(
      txs.every(t => t.fee > 0 && t.signedBytes <= maxTxBytes && /^[a-f0-9]{64}$/.test(t.hash)),
    );
    if (index === 0) {
      assert(c.alteredAnchorRejected && c.redirectedBatchRejected);
      assert.equal(c.confirmed.returnAddr.credential.scriptHash, c.campaign);
      assert.equal(c.confirmed.anchor.dataHash, c.snapshot.anchorHash);
      assert.equal(c.confirmed.anchor.url, c.snapshot.anchorUrl);
      assert.equal(c.confirmed.govAction.tag, 'InfoAction');
      assert.equal(c.confirmed.deposit, e.deposit);
      assert.equal(select('collect-return')[0].rewards, e.deposit);
      assert(select('collect-return')[0].standalone);
      assert.deepEqual(
        select('claim').map(t => t.paid.length),
        [1, 1, 2, 4],
      );
      assert(select('claim').filter(t => t.standalone).length >= 2);
      for (const kind of ['pledge', 'submit', 'claim'])
        assert(select(kind).some(t => t.staleCompetitorRejected));
    } else {
      assert(select('refund').every(t => t.standalone && t.paid.length === 1));
    }
  }
}

// The same for the rehearsal with 100 contributors in hundred.mjs.
export function checkHundred({ campaigns, deposit, lifetime }) {
  assert.equal(deposit, 1000000000);
  assert.equal(lifetime, 2);
  assert.equal(campaigns.length, 2);
  for (const [k, c] of campaigns.entries()) {
    const kinds = c.transactions.map(t => t.kind);
    const count = kind => kinds.filter(x => x === kind).length;
    assert.equal(count('create'), 1);
    assert.equal(count('pledge'), 100);
    assert.equal(count('submit'), k === 0 ? 1 : 0);
    assert.equal(count('collect-return'), k === 0 ? 1 : 0);
    assert.deepEqual(
      c.transactions.filter(t => t.paid.length).map(t => [t.kind, t.paid.length]),
      [1, 30, 30, 30, 9].map(n => [k === 0 ? 'claim' : 'refund', n]),
    );
    assert(c.transactions.every(t => t.signedBytes <= 16384 && t.fee <= 3000000));
    assert(c.transactions.flatMap(t => t.paid).every(n => n === 10000000));
    // Everyone is paid at the address that pledged, and only there.
    const from = c.transactions.filter(t => t.kind === 'pledge').map(t => t.creditedAddress);
    assert.equal(new Set(from).size, 100);
    assert.deepEqual(c.transactions.flatMap(t => t.payoutAddresses).sort(), from.sort());
    const epochs = kind =>
      new Set(c.transactions.filter(t => t.kind === kind).map(t => t.epoch - c.snapshot.epoch));
    assert.deepEqual([...epochs('pledge')], k === 0 ? [0, 1, 2] : [0, 1]);
    if (k === 0) assert.deepEqual([...epochs('submit')], [2]);
    else assert([...epochs('refund')].every(x => x >= 3));
    assert.equal(c.settlement.contributors, 100);
    assert.equal(c.settlement.credited, deposit);
    assert.equal(c.settlement.paid, deposit);
    assert.equal(c.settlement.retainedReserve, 33000000);
    assert.equal(c.settlement.payoutTopUps, 0);
    assert(c.recovered);
  }
  const [a] = campaigns;
  assert.deepEqual(a.rush, { together: 10, refused: 9 });
  assert(a.earlyRefundRejected && a.earlyCollectionRejected && a.lastSlotCompetitorRejected);
  // Submitted in the third epoch, so it returns two epochs after the frozen date.
  assert.equal(a.proposedIn, a.snapshot.epoch + 2);
  assert.equal(a.returnedIn, a.proposedIn + lifetime + 2);
}
