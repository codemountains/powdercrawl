-- One completed JST reporting day and the immutable R2 object it came from.
CREATE TABLE obsdl_days (
  day INTEGER PRIMARY KEY,
  raw_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL
);

-- Each JSON array contains the 24 hourly observations from 01:00 through 24:00 JST.
CREATE TABLE obsdl_station_days (
  station_id TEXT NOT NULL REFERENCES stations(id),
  day INTEGER NOT NULL REFERENCES obsdl_days(day) ON DELETE CASCADE,
  readings TEXT NOT NULL,
  PRIMARY KEY (station_id, day)
) WITHOUT ROWID;
CREATE INDEX obsdl_station_days_day ON obsdl_station_days(day);
