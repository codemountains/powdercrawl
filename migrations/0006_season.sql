-- A single nationwide publication. Dates are JST calendar dates and times are UTC milliseconds.
CREATE TABLE season_publication (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  end_date TEXT NOT NULL,
  digest TEXT NOT NULL,
  raw_key TEXT,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL
);

CREATE TABLE season_readings (
  station_id TEXT PRIMARY KEY REFERENCES stations(id),
  start_date TEXT,
  snowfall INTEGER,
  quality INTEGER,
  state TEXT NOT NULL
) WITHOUT ROWID;

CREATE TRIGGER web_season_added AFTER INSERT ON season_publication BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER web_season_revised AFTER UPDATE ON season_publication BEGIN
  UPDATE web_revision SET version = version + 1 WHERE id = 1;
END;
