import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  addr,
  c,
  cutoffSlot,
  ledger,
  metadata,
  params,
  pledge,
  readySlot,
  s,
  target,
} from './__tests__/example.js';
import { keyOf, preprodMs, utf8 } from './campaign.js';
import { json, type Koios } from './chain.js';
import { collectEvidence } from './acceptance.js';

afterEach(() => vi.restoreAllMocks());

function round(submit: boolean) {
  const l = ledger();
  l.next({ kind: 'create' });
  l.next(pledge(1, 270000000n));
  l.next(pledge(2, target - 270000000n));
  const submitted = submit ? l.next({ kind: 'submit' }) : null;
  l.h.slot = submit ? readySlot : cutoffSlot;
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(l.h.slot));
  if (submit) {
    l.h.rewards = target + 100n;
    l.next({ kind: 'collect-return' });
    l.h.rewards = 0n;
  }
  const kind = submit ? 'claim' : 'refund';
  const first = l.next({ kind, keys: [keyOf(addr(2))] });
  const preview = JSON.parse(
    json({
      network: 'preprod',
      magic: 1,
      campaign: c.id,
      operation: kind,
      transaction: first.txId,
      fee: first.fee,
      payouts: first.payouts,
    }),
  );
  const last = l.next({ kind, keys: [keyOf(addr(1))] });
  const credit = {
    type: 'proposal_refund',
    amount: s.target,
    earned_epoch: params.epoch_no + 7,
    spendable_epoch: params.epoch_no + 8,
  };
  const api: Koios = async (path, args) => {
    if (path.startsWith('proposal_list?'))
      return [
        {
          proposal_tx_hash: submitted?.txId,
          proposal_index: 0,
          proposal_type: 'InfoAction',
          proposed_epoch: s.epoch,
          dropped_epoch: credit.spendable_epoch,
          expired_epoch: credit.earned_epoch,
          enacted_epoch: null,
          meta_hash: s.anchorHash,
          meta_url: s.anchorUrl,
          return_address: c.reward,
          deposit: s.target,
        },
      ];
    if (path === 'account_rewards') return [{ stake_address: c.reward, rewards: [credit] }];
    if (path === 'tx_status') return [{ tx_hash: last.txId, num_confirmations: 7 }];
    if (path === `epoch_params?_epoch_no=${s.epoch}`) return [params];
    return l.api(path, args);
  };
  return { api, preview, credit };
}

describe('T05 public evidence collector against synthetic histories', () => {
  it('requires an exact proposal, reward credit, independent preview and multiple confirmed payments', async () => {
    const { api, preview, credit } = round(true);
    const report = await collectEvidence(api, c, utf8(metadata), 'submitted', preview);
    expect(report.settlement).toMatchObject({
      credited: String(target),
      principalRepaid: String(target),
      outstanding: '0',
      permanentTopUps: '0',
      excessRewards: '100',
    });
    expect(report.returnEvidence?.credit).toEqual(credit);
    await expect(
      collectEvidence(api, c, utf8(metadata), 'submitted', { ...preview, fee: '1' }),
    ).rejects.toThrow(/preview/);
    await expect(collectEvidence(api, c, utf8(metadata), 'refunded')).rejects.toThrow(
      /unsubmitted/,
    );
    credit.type = 'treasury';
    await expect(collectEvidence(api, c, utf8(metadata), 'submitted', preview)).rejects.toThrow(
      /return/,
    );
  });
  it('reconciles an unsubmitted round and rejects changed metadata and an unconfirmed last payment', async () => {
    const { api } = round(false);
    const report = await collectEvidence(api, c, utf8(metadata), 'refunded');
    expect(report.settlement.principalRepaid).toBe(String(target));
    expect(report.returnEvidence).toBeUndefined();
    await expect(collectEvidence(api, c, utf8(`${metadata} `), 'refunded')).rejects.toThrow(
      /metadata/,
    );
    await expect(
      collectEvidence(
        async (path, b) => (path === 'tx_status' ? [] : api(path, b)),
        c,
        utf8(metadata),
        'refunded',
      ),
    ).rejects.toThrow();
  });
});
