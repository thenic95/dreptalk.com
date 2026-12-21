import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { c, ledger, metadata, pledge, slot } from './__tests__/example.js';
import { preprodMs } from './campaign.js';
import { register, loadCampaign, refresh, syncCampaigns } from './store.js';

const db = env.DB;
const now = preprodMs(slot);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => vi.restoreAllMocks());
describe('campaign registry and D1 chain projection', () => {
  it('keeps canonical metadata immutable and marks missing sources stale', async () => {
    await expect(register(db, c, `${metadata}x`, now)).rejects.toThrow(/integrity/);
    await register(db, c, metadata, now);
    expect((await loadCampaign(db, c.id))?.projection).toBeNull();
    const l = ledger();
    expect(await syncCampaigns(db, l.api, now)).toEqual({ items: 1, failed: 1 });
    l.next({ kind: 'create' });
    await refresh(db, c, l.api, now + 1);
    const record = await loadCampaign(db, c.id);
    expect(record?.projection?.history).toHaveLength(1);
    expect(record?.stale).toBe(false);
    await expect(
      refresh(
        db,
        c,
        async () => {
          throw Error('offline');
        },
        now + 2,
      ),
    ).rejects.toThrow('offline');
    expect((await loadCampaign(db, c.id))?.stale).toBe(true);
    await db.prepare("UPDATE cosponsor_campaigns SET metadata='changed'").run();
    await expect(loadCampaign(db, c.id)).rejects.toThrow(/snapshot/);
  });
  it('replaces event rows on rollback and ignores an older projection', async () => {
    await register(db, c, metadata, now);
    const l = ledger();
    const create = l.next({ kind: 'create' });
    l.next(pledge(1, 200000000n));
    await refresh(db, c, l.api, now + 5);
    const hashes = async () =>
      (
        await db
          .prepare('SELECT tx_hash FROM cosponsor_events ORDER BY position')
          .all<{ tx_hash: string }>()
      ).results.map(x => x.tx_hash);
    expect(await hashes()).toHaveLength(2);
    l.txs.pop();
    await refresh(db, c, l.api, now + 4);
    expect(await hashes()).toHaveLength(2);
    await refresh(db, c, l.api, now + 6);
    expect(await hashes()).toEqual([create.txId]);
    expect((await loadCampaign(db, c.id))?.projection?.history).toHaveLength(1);
  });
});
