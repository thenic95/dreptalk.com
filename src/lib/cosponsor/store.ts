/// <reference types="@cloudflare/workers-types" />
import { campaign, check, digest, utf8, type Campaign } from './campaign.js';
import { json, readChain, UnconfirmedOpening, type Koios, type View } from './chain.js';

// Other unconfirmed openings of the same draft registered in the last 24 hours.
const PENDING =
  'SELECT COUNT(*) FROM cosponsor_campaigns WHERE draft_slug=? AND projection IS NULL AND created_at>=? AND id<>?';
const pendingArgs = (c: Campaign, now: number) => [c.s.draft, now - 86400000, c.id];

export async function pendingOpenings(db: D1Database, c: Campaign, now: number) {
  const row = await db
    .prepare(`SELECT (${PENDING}) AS n`)
    .bind(...pendingArgs(c, now))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// checked_at starts at the registration time, so a new row queues behind the
// campaigns already waiting instead of jumping ahead of all of them.
// With a bound, the count and the insert are one statement, so openings that
// arrive together cannot all pass it. Returns false only when the bound
// refused a campaign that is not registered yet.
export async function register(
  db: D1Database,
  c: Campaign,
  metadata: string,
  now: number,
  bound = Number.MAX_SAFE_INTEGER,
) {
  check(digest(utf8(metadata)) === c.s.anchorHash, 'Metadata integrity failure.');
  const added = await db
    .prepare(`INSERT OR IGNORE INTO cosponsor_campaigns (id,draft_slug,anchor_hash,snapshot,metadata,created_at,checked_at)
    SELECT ?,?,?,?,?,?,? WHERE (${PENDING}) < ?`)
    .bind(
      c.id,
      c.s.draft,
      c.s.anchorHash,
      json(c.s),
      metadata,
      now,
      now,
      ...pendingArgs(c, now),
      bound,
    )
    .run();
  if (added.meta.changes) return true;
  return (
    (await db.prepare('SELECT 1 FROM cosponsor_campaigns WHERE id=?').bind(c.id).first()) !== null
  );
}

export async function loadCampaign(db: D1Database, id: string) {
  const row = await db
    .prepare('SELECT snapshot, metadata, projection, stale FROM cosponsor_campaigns WHERE id = ?')
    .bind(id)
    .first<{ snapshot: string; metadata: string; projection: string | null; stale: number }>();
  if (!row) return null;
  const c = campaign(JSON.parse(row.snapshot));
  check(
    c.id === id && digest(utf8(row.metadata)) === c.s.anchorHash,
    'Published snapshot mismatch.',
  );
  return {
    c,
    metadata: row.metadata,
    projection: row.projection ? (JSON.parse(row.projection) as View) : null,
    stale: !!row.stale,
  };
}

// Replace the complete projection on rollback, including events that disappeared.
// The cursor check prevents a slow older read from overwriting a newer one.
export async function refresh(db: D1Database, c: Campaign, api: Koios, now = Date.now()) {
  try {
    const view = await readChain(c, api);
    await db.batch([
      db
        .prepare(
          'UPDATE cosponsor_campaigns SET projection=?,checked_at=?,stale=0 WHERE id=? AND checked_at<=?',
        )
        .bind(json(view), now, c.id, now),
      db
        .prepare(
          'DELETE FROM cosponsor_events WHERE campaign_id=? AND EXISTS (SELECT 1 FROM cosponsor_campaigns WHERE id=? AND checked_at=?)',
        )
        .bind(c.id, c.id, now),
      db
        .prepare(`INSERT INTO cosponsor_events(campaign_id,tx_hash,position,event)
        SELECT c.id, json_extract(e.value,'$.hash'),e.key,e.value FROM cosponsor_campaigns c,json_each(c.projection,'$.history') e
        WHERE c.id=? AND c.checked_at=?`)
        .bind(c.id, now),
    ]);
    return view;
  } catch (e) {
    await db
      .prepare('UPDATE cosponsor_campaigns SET stale=1,checked_at=? WHERE id=? AND checked_at<=?')
      .bind(now, c.id, now)
      .run();
    throw e;
  }
}
// Campaigns with a confirmed projection and unconfirmed openings take turns,
// so new registrations can never stop the refresh of a live campaign.
export async function syncCampaigns(db: D1Database, api: Koios, now: number) {
  const lane = (where: string) =>
    db.prepare(
      `SELECT id FROM cosponsor_campaigns WHERE ${where} ORDER BY checked_at, created_at LIMIT 2`,
    );
  const [live, opening] = await db.batch<{ id: string }>([
    lane('projection IS NOT NULL'),
    lane('projection IS NULL AND created_at>=?').bind(now - 86400000),
  ]);
  const ids = [live.results[0], opening.results[0], live.results[1], opening.results[1]]
    .filter(x => x !== undefined)
    .slice(0, 2);
  let failed = 0;
  for (const { id } of ids) {
    try {
      const data = await loadCampaign(db, id);
      if (data) await refresh(db, data.c, api, now);
    } catch (e) {
      failed++;
      if (!(e instanceof UnconfirmedOpening))
        console.warn(`[cosponsor] sync ${id}: ${e instanceof Error ? e.message : 'unknown error'}`);
      // A row that cannot even be loaded must still move to the back of its lane.
      await db
        .prepare('UPDATE cosponsor_campaigns SET stale=1,checked_at=? WHERE id=? AND checked_at<?')
        .bind(now, id, now)
        .run();
    }
  }
  return { items: ids.length, failed };
}
