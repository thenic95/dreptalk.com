-- Store each published CoSponsor document once. Every unsigned opening used to
-- copy it, about 458 KB for a request of 1.3 KB.
CREATE TABLE cosponsor_metadata (
  anchor_hash TEXT PRIMARY KEY,
  metadata TEXT NOT NULL
);
INSERT OR IGNORE INTO cosponsor_metadata (anchor_hash, metadata)
  SELECT anchor_hash, metadata FROM cosponsor_campaigns;
ALTER TABLE cosponsor_campaigns DROP COLUMN metadata;
-- Rewritten on every refresh and never read. The projection has the same
-- history, so a later reader can rebuild it from there.
DROP TABLE cosponsor_events;
