CREATE TABLE hourly_snowfall (
  station_id TEXT NOT NULL REFERENCES stations(id),
  observed_at INTEGER NOT NULL,
  value INTEGER,
  quality INTEGER,
  state TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (station_id, observed_at)
) WITHOUT ROWID;
CREATE INDEX hourly_snowfall_hour ON hourly_snowfall(observed_at);

-- A null digest records an unsuccessful attempt and leaves the hour eligible for retry.
CREATE TABLE hourly_snowfall_ingests (
  observed_at INTEGER PRIMARY KEY,
  source_url TEXT NOT NULL,
  digest TEXT,
  last_attempt_at INTEGER NOT NULL
);
CREATE TRIGGER web_snowfall_hour_added AFTER INSERT ON hourly_snowfall_ingests
WHEN NEW.digest IS NOT NULL BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER web_snowfall_hour_revised AFTER UPDATE OF digest ON hourly_snowfall_ingests
WHEN NEW.digest IS NOT OLD.digest BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER web_snowfall_hour_removed AFTER DELETE ON hourly_snowfall_ingests
WHEN OLD.digest IS NOT NULL BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
