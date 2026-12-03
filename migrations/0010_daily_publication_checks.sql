-- Existing daily checks used midnight JST to identify the morning publication.
-- Keep completed work and partial raw-file recovery in the morning slot.
UPDATE daily_ingests SET checked_for = checked_for + 18000000
  WHERE (checked_for + 32400000) % 86400000 = 0;
INSERT OR IGNORE INTO daily_staging (checked_for, day, kind, hash, fetched_at)
  SELECT checked_for + 18000000, day, kind, hash, fetched_at
  FROM daily_staging WHERE (checked_for + 32400000) % 86400000 = 0;
DELETE FROM daily_staging WHERE (checked_for + 32400000) % 86400000 = 0;

-- UTC timestamp of the most recent JMA update slot checked for this reporting date.
-- A legacy publication or a manual import has no scheduled check associated with it.
ALTER TABLE season_publication ADD COLUMN checked_for INTEGER NOT NULL DEFAULT 0;

DROP TRIGGER web_season_revised;
CREATE TRIGGER web_season_revised AFTER UPDATE OF end_date, digest, raw_key, fetched_at, published_at ON season_publication BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
