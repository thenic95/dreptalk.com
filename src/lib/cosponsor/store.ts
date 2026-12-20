/// <reference types="@cloudflare/workers-types" />
import { campaign, check, digest, utf8, type Campaign } from './campaign.js';
import { json, readChain, type Koios, type View } from './chain.js';

export async function register(db: D1Database, c: Campaign, metadata: string, now: number) {
  check(digest(utf8(metadata)) === c.s.anchorHash, 'Metadata integrity failure.');
  await db
    .prepare(`INSERT OR IGNORE INTO cosponsor_campaigns (id,draft_slug,anchor_hash,snapshot,metadata,created_at)
    VALUES (?,?,?,?,?,?)`)
    .bind(c.id, c.s.draft, c.s.anchorHash, json(c.s), metadata, now)
    .run();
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
export async function syncCampaigns(db: D1Database, api: Koios, now: number) {
  const rows = await db
    .prepare(`SELECT id FROM cosponsor_campaigns WHERE projection IS NOT NULL OR created_at>=?
    ORDER BY checked_at LIMIT 2`)
    .bind(now - 86400000)
    .all<{ id: string }>();
  let failed = 0;
  for (const { id } of rows.results) {
    try {
      const data = await loadCampaign(db, id);
      if (data) await refresh(db, data.c, api, now);
    } catch {
      failed++;
    }
  }
  return { items: rows.results.length, failed };
}
