-- A successful final check can leave the published revision unchanged.
CREATE TABLE hourly_final_checks (
  observed_at INTEGER PRIMARY KEY REFERENCES ingest_hours(observed_at) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL
);
