import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { c, ledger, metadata, pledge, s, slot, url } from './__tests__/example.js';
import { epochStart, preprodMs } from './campaign.js';
import { freeze, type Koios } from './chain.js';
import { loadCampaign, refresh, register, syncCampaigns } from './store.js';

const db = env.DB;
const RUN = 300; // seconds between two governance sync runs
let nonce = 0;
afterEach(() => vi.restoreAllMocks());

// Live campaign c: opened, funded once and synced once at `slot`.
async function setup() {
  const l = ledger();
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(l.h.slot));
  await register(db, c, metadata, preprodMs(slot));
  l.next({ kind: 'create' });
  l.next(pledge(1, 125000000n));
  // Only c has a state token. Every other campaign is an unconfirmed opening.
  const api: Koios = async (path, body) =>
    path === 'asset_utxos' && (body as { _asset_list: string[][] })._asset_list[0][0] !== c.id
      ? []
      : l.api(path, body);
  await refresh(db, c, api, preprodMs(slot));
  return { l, api };
}
// An unsigned opening, registered the way the evaluation route does it.
async function unopened(l: ReturnType<typeof ledger>, now: number) {
  const n = (++nonce).toString(16).padStart(32, '0');
  const x = freeze(l.context().params, s.seed, s.draft, url, metadata, epochStart(s.epoch + 1), n);
  await register(db, x, metadata, now);
  return x.id;
}
const checkedAt = async (id: string) =>
  (await db
    .prepare('SELECT checked_at FROM cosponsor_campaigns WHERE id=?')
    .bind(id)
    .first<{ checked_at: number }>())!.checked_at;
// Runs the sync `runs` times, five minutes apart, registering `perRun` new
// openings before each. Returns the runs in which c was refreshed.
async function ticks(l: ReturnType<typeof ledger>, api: Koios, runs: number, perRun: number) {
  const refreshed: number[] = [];
  for (let run = 1; run <= runs; run++) {
    l.h.slot += RUN;
    const now = preprodMs(l.h.slot);
    vi.mocked(Date.now).mockReturnValue(now);
    for (let i = 0; i < perRun; i++) await unopened(l, now);
    await syncCampaigns(db, api, now);
    if ((await checkedAt(c.id)) === now) refreshed.push(run);
  }
  return refreshed;
}

describe('campaign sync queue', () => {
  it('refreshes a live campaign every run while two new openings arrive per run', {
    timeout: 60_000,
  }, async () => {
    const { l, api } = await setup();
    expect(await ticks(l, api, 4, 2)).toEqual([1, 2, 3, 4]);
  });

  it('refreshes a live campaign on the first run after a burst of openings', {
    timeout: 60_000,
  }, async () => {
    const { l, api } = await setup();
    for (let i = 0; i < 6; i++) await unopened(l, preprodMs(l.h.slot));
    expect(await ticks(l, api, 1, 0)).toEqual([1]);
  });

  it('still reaches every opening in turn', { timeout: 60_000 }, async () => {
    const { l, api } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(await unopened(l, preprodMs(l.h.slot)));
    await ticks(l, api, 4, 0);
    for (const id of ids) expect(await checkedAt(id)).toBeGreaterThan(preprodMs(slot));
  });

  it('moves a campaign that cannot be loaded to the back of the queue', {
    timeout: 60_000,
  }, async () => {
    const { l, api } = await setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // After a template change, the id derived from a stored snapshot no longer
    // equals the stored id. Two such campaigns, at the head of the queue:
    const broken = [`${'ab'.repeat(27)}00`, `${'ab'.repeat(27)}01`];
    for (const id of broken) {
      const old = await unopened(l, preprodMs(slot));
      await db
        .prepare("UPDATE cosponsor_campaigns SET id=?, projection='{}', checked_at=0 WHERE id=?")
        .bind(id, old)
        .run();
    }
    await expect(loadCampaign(db, broken[0])).rejects.toThrow('Published snapshot mismatch.');
    // Three rows share two places per run, so c is never skipped twice in a row.
    expect((await ticks(l, api, 6, 0)).length).toBeGreaterThanOrEqual(3);
    expect(warn).toHaveBeenCalledWith(
      `[cosponsor] sync ${broken[0]}: Published snapshot mismatch.`,
    );
  });
});
