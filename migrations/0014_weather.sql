-- Group hourly station payloads by the same ID prefix used for precipitation history.
CREATE TABLE hourly_weather (
  station_group TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  readings TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (station_group, observed_at)
) WITHOUT ROWID;
CREATE INDEX hourly_weather_time ON hourly_weather(observed_at);
CREATE TABLE hourly_weather_extremes (
  station_group TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  readings TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (station_group, observed_at)
) WITHOUT ROWID;
CREATE INDEX hourly_weather_extremes_time ON hourly_weather_extremes(observed_at);

-- An old Worker can still publish snow while new weather data is being rolled out.
CREATE TABLE hourly_weather_ingests (
  observed_at INTEGER PRIMARY KEY,
  digest TEXT NOT NULL
);
CREATE TABLE hourly_weather_extreme_ingests (
  observed_at INTEGER PRIMARY KEY REFERENCES ingest_hours(observed_at) ON DELETE CASCADE,
  manifest TEXT NOT NULL
);
CREATE TABLE weather_start (
  id INTEGER PRIMARY KEY CHECK(id=1),
  first_hour INTEGER NOT NULL
);
INSERT INTO weather_start VALUES (1, ((unixepoch('now') + 3599) / 3600) * 3600000);

CREATE TRIGGER web_weather_added AFTER INSERT ON hourly_weather_ingests BEGIN
  UPDATE web_revision SET version=version+1 WHERE id=1;
END;
CREATE TRIGGER web_weather_revised AFTER UPDATE ON hourly_weather_ingests WHEN OLD.digest IS NOT NEW.digest BEGIN
  UPDATE web_revision SET version=version+1 WHERE id=1;
END;
CREATE TRIGGER web_weather_removed AFTER DELETE ON hourly_weather_ingests BEGIN
  UPDATE web_revision SET version=version+1 WHERE id=1;
END;
