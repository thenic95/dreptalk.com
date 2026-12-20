-- Preprod discovery registry. Only confirmed chain projections are public.
CREATE TABLE cosponsor_campaigns (
  id TEXT PRIMARY KEY CHECK(length(id)=56),
  draft_slug TEXT NOT NULL,
  anchor_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  metadata TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL DEFAULT 0,
  projection TEXT,
  stale INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX cosponsor_discovery ON cosponsor_campaigns(checked_at);
CREATE INDEX cosponsor_draft ON cosponsor_campaigns(draft_slug, created_at);
CREATE TABLE cosponsor_events (
  campaign_id TEXT NOT NULL REFERENCES cosponsor_campaigns(id) ON DELETE CASCADE,
  tx_hash TEXT NOT NULL,
  position INTEGER NOT NULL,
  event TEXT NOT NULL,
  PRIMARY KEY(campaign_id,tx_hash)
);
