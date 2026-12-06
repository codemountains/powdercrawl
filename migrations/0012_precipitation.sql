-- Group station readings by ID prefix to bound hourly writes and single-station history reads.
CREATE TABLE hourly_precipitation (
  station_group TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  readings TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (station_group, observed_at)
) WITHOUT ROWID;
CREATE INDEX hourly_precipitation_time ON hourly_precipitation(observed_at);
-- A Worker from before the rollout can publish or correct the snow CSV manifest alone.
CREATE TABLE hourly_precipitation_ingests (
  observed_at INTEGER PRIMARY KEY REFERENCES ingest_hours(observed_at) ON DELETE CASCADE,
  hash TEXT NOT NULL
);

CREATE TABLE daily_precipitation (
  station_group TEXT NOT NULL,
  day INTEGER NOT NULL,
  readings TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (station_group, day)
) WITHOUT ROWID;
CREATE INDEX daily_precipitation_day ON daily_precipitation(day);

CREATE TABLE daily_precipitation_ingests (
  day INTEGER PRIMARY KEY,
  checked_for INTEGER NOT NULL,
  hash TEXT NOT NULL
);
-- Historical imports and corrections must not extend newly introduced series before rollout.
CREATE TABLE precipitation_start (
  id INTEGER PRIMARY KEY CHECK(id=1),
  day INTEGER NOT NULL,
  first_hour INTEGER NOT NULL
);
INSERT INTO precipitation_start (id, day, first_hour) VALUES (1,
  unixepoch('now', '+9 hours', 'start of day', '-9 hours') * 1000,
  ((unixepoch('now') + 3599) / 3600) * 3600000
);
