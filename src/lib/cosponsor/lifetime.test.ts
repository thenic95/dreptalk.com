// @vitest-environment happy-dom
// The collection date is frozen from the governance lifetime that the chain
// data source reports at opening. Plutus cannot check it later.
import { Storage } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { c, cutoffSlot, ledger, metadata, params, slot, url } from './__tests__/example.js';
import { bridge } from './__tests__/wallet.js';
import { campaign, digest, epochStart, preprodMs } from './campaign.js';
import { type FormFields, openReview, prepare } from './client.js';

const refused = 'Unexpected Preprod governance parameters. Do not open or fund this campaign.';
beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage());
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const fields: FormFields = {
  title: 'T',
  abstract: 'A',
  motivation: 'M',
  rationale: 'R',
  references: [],
  surveyRef: '',
  signAsAuthor: false,
  authorName: '',
};
function open(lifetime: number) {
  const hash = digest(new TextEncoder().encode(metadata));
  vi.stubGlobal('cardano', bridge().extensions);
  vi.stubGlobal('fetch', async (path: string) => {
    const key = path.split('?')[0].split('/').pop();
    if (key === 'wallet') return Response.json({ verified: true });
    if (key === 'metadata') return Response.json({ anchorHash: hash, anchorUrl: url });
    return Response.json({
      metadata,
      params: { ...params, gov_action_lifetime: lifetime },
      slot,
      url,
      fundingPaused: false,
    });
  });
  const until = new Date(preprodMs(cutoffSlot)).toISOString().slice(0, 16);
  return openReview('test', fields, 'lace', until);
}

describe('governance lifetime frozen at opening', { timeout: 60_000 }, () => {
  it('opens with a lifetime of 1 to 15 epochs', async () => {
    const review = await open(6);
    expect(review.c.s.earliestReturnMs).toBe(preprodMs(epochStart(params.epoch_no + 8)));
    expect((await open(1)).c.s.lifetime).toBe(1);
    expect((await open(15)).c.s.lifetime).toBe(15);
  });
  it('refuses a longer lifetime before anything is signed', async () => {
    await expect(open(16)).rejects.toThrow(refused);
    await expect(open(1000)).rejects.toThrow(refused);
  });
  it('refuses to fund or submit such a campaign, but still repays it', async () => {
    vi.stubGlobal('cardano', bridge().extensions);
    const lifetime = 1000;
    const odd = campaign({
      ...c.s,
      lifetime,
      earliestReturnMs: preprodMs(epochStart(c.s.epoch + lifetime + 2)),
    });
    const l = ledger();
    l.next({ kind: 'create' });
    // A source that keeps reporting the same lifetime passes the funding check.
    const ctx = { ...l.context(), params: { ...params, gov_action_lifetime: lifetime } };
    await expect(prepare(odd, metadata, ctx, 'lace', 'pledge', 130_000_000n)).rejects.toThrow(
      refused,
    );
    await expect(prepare(odd, metadata, ctx, 'lace', 'submit')).rejects.toThrow(refused);
    const { payment } = bridge();
    const credits = [{ address: payment, amount: 130_000_000n }];
    const due = {
      ...ctx,
      slot: cutoffSlot,
      current: { ...ctx.current!, state: { ...ctx.current!.state, credits } },
    };
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(cutoffSlot));
    const refund = await prepare(odd, metadata, due, 'lace', 'refund', undefined, payment);
    expect(refund.tx.payouts).toEqual([{ ...credits[0], topUp: 0n }]);
  });
});
