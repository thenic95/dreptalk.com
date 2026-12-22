import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import recorded from '../../../cosponsor/evidence/local.json';
import crowd from '../../../cosponsor/evidence/local-100.json';
import { checkHundred, checkLedger } from '../../../scripts/cosponsor/check-ledger.mjs';
import script from './script.json';

const check = (report: typeof recorded) => checkLedger(report, script.hash, 16384);

describe('disposable ledger evidence', () => {
  it('reconciles all three recorded campaigns', () => {
    check(recorded);
  });

  it('rejects a submission at the exclusive cutoff', () => {
    const report = structuredClone(recorded);
    const round = report.campaigns[0];
    const submission = round.transactions.find(tx => tx.kind === 'submit')!;
    submission.slot = round.snapshot.cutoffSlot;
    expect(() => check(report)).toThrow();
  });

  it('rejects a refund one slot early', () => {
    const report = structuredClone(recorded);
    const round = report.campaigns[1];
    const refund = round.transactions.find(tx => tx.kind === 'refund')!;
    refund.slot = round.snapshot.cutoffSlot - 1;
    expect(() => check(report)).toThrow();
  });

  it('rejects collecting before the local ledger return guard', () => {
    const report = structuredClone(recorded);
    const round = report.campaigns[0];
    const collection = round.transactions.find(tx => tx.kind === 'collect-return')!;
    collection.slot = (round.snapshot.epoch + report.lifetime + 2) * report.epochLength - 1;
    expect(() => check(report)).toThrow();
  });

  it('rejects redirected payouts even when all totals still match', () => {
    const report = structuredClone(recorded);
    const [a, b] = report.campaigns[2].transactions.filter(tx => tx.kind === 'refund');
    [a.payoutAddresses, b.payoutAddresses] = [b.payoutAddresses, a.payoutAddresses];
    expect(() => check(report)).toThrow();
  });
});

describe('ledger evidence with 100 contributors', () => {
  it('reconciles a returned and a refunded campaign', () => {
    checkHundred(crowd);
    for (const x of crowd.campaigns) expect(x.templateHash).toBe(script.hash);
  });
  it.each<[string, (r: typeof crowd) => void]>([
    ['a missing contributor', r => r.campaigns[0].settlement.contributors--],
    ['a short repayment', r => r.campaigns[1].transactions.at(-1)!.paid[0]--],
    [
      'a redirected payout',
      r => {
        const paid = r.campaigns[1].transactions.at(-1)!.payoutAddresses;
        paid[0] = paid[1];
      },
    ],
    ['an oversized transaction', r => (r.campaigns[0].transactions[100].signedBytes = 16385)],
    ['an accepted early refund', r => (r.campaigns[0].earlyRefundRejected = false)],
    [
      'a submission in the first epoch',
      r => (r.campaigns[0].proposedIn = r.campaigns[0].snapshot.epoch),
    ],
  ])('refuses %s', (_, change) => {
    const report = structuredClone(crowd);
    change(report);
    expect(() => checkHundred(report)).toThrow();
  });
});

describe('development ledger command', () => {
  // The runner must reject these before it resolves tools or starts a node.
  it.each([
    ['--network', 'mainnet'],
    ['--wallet', 'wallet.json'],
    ['--ogmios', 'https://example.invalid'],
    ['--evidence'],
    ['--relaxed', '--evidence'],
  ])('refuses %s', (...args) => {
    const result = spawnSync(process.execPath, ['scripts/cosponsor/run-local.mjs', ...args], {
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('The local test accepts no wallets or external endpoints.');
    expect(result.stdout).not.toContain('Local network');
  });
});
