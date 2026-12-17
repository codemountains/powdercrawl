-- One durable work item per version of a cache object. Retain the evidence for
-- 14 days even when decoding fails or the report is not selected for publication.
CREATE TABLE upper_air_ingests (
  id INTEGER PRIMARY KEY,
  cache TEXT NOT NULL CHECK (cache IN ('jp','uk_us')),
  source_url TEXT NOT NULL,
  etag TEXT NOT NULL,
  size INTEGER NOT NULL,
  cache_modified_at INTEGER NOT NULL,
  reference_at INTEGER NOT NULL,
  wmo_id TEXT NOT NULL,
  bulletin TEXT NOT NULL,
  bbb TEXT NOT NULL,
  detected_at INTEGER NOT NULL,
  fetched_at INTEGER,
  raw_key TEXT,
  sha256 TEXT,
  body_digest TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','processed','failed','quarantined','expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  UNIQUE(source_url, etag, size, cache_modified_at)
);
CREATE INDEX upper_air_work ON upper_air_ingests(state, retry_at);
CREATE INDEX upper_air_coverage ON upper_air_ingests(reference_at, wmo_id);
CREATE INDEX upper_air_digest ON upper_air_ingests(sha256);

CREATE TABLE upper_air_cache_state (
  cache TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  retry_at INTEGER NOT NULL
) WITHOUT ROWID;

-- An unsuccessful first delivery still changes the visible availability.
CREATE TRIGGER upper_air_failure_changed AFTER UPDATE OF state ON upper_air_ingests
WHEN (OLD.state IN ('failed','quarantined','expired')) <> (NEW.state IN ('failed','quarantined','expired'))
  AND NOT EXISTS (SELECT 1 FROM upper_air_current WHERE reference_at=NEW.reference_at AND wmo_id=NEW.wmo_id)
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;
CREATE TRIGGER upper_air_start_added AFTER INSERT ON upper_air_start
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;
CREATE TRIGGER upper_air_start_changed AFTER UPDATE OF first_reference ON upper_air_start
WHEN OLD.first_reference <> NEW.first_reference
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;

-- A round without a complete listing has unknown coverage.
CREATE TABLE upper_air_listing_failures (reference_at INTEGER PRIMARY KEY);
CREATE TRIGGER upper_air_listing_failed AFTER INSERT ON upper_air_listing_failures
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;
CREATE TRIGGER upper_air_listing_restored AFTER DELETE ON upper_air_listing_failures
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;
