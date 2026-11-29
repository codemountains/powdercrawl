-- The eight validated files for one hour and the associated observations are
-- published in the same D1 transaction. All timestamps are UTC milliseconds.
CREATE TABLE ingest_hours (
  observed_at INTEGER PRIMARY KEY,
  manifest TEXT NOT NULL,
  published_at INTEGER NOT NULL
);

CREATE TABLE observations (
  station_id TEXT NOT NULL REFERENCES stations(id),
  observed_at INTEGER NOT NULL,
  snow_depth REAL,
  snow_depth_quality INTEGER,
  snowfall_24h REAL,
  snowfall_24h_quality INTEGER,
  snow_depth_status TEXT NOT NULL,
  snowfall_24h_status TEXT NOT NULL,
  extras TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (station_id, observed_at)
) WITHOUT ROWID;
CREATE INDEX observations_hour ON observations(observed_at);

CREATE TABLE ingest_failures (
  observed_at INTEGER PRIMARY KEY,
  attempts INTEGER NOT NULL,
  last_attempt_at INTEGER NOT NULL,
  last_error TEXT NOT NULL,
  expired INTEGER NOT NULL DEFAULT 0
);

-- Append-only outcomes survive a successful retry. Replaying an unchanged revision emits
-- metrics to Worker logs but does not write a new observation or publication event.
CREATE TABLE ingest_events (
  event_at INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  file_count INTEGER NOT NULL,
  detail TEXT
);
CREATE INDEX ingest_events_time ON ingest_events(event_at);
