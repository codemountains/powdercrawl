-- day and checked_for are UTC milliseconds for the start of a JST calendar day.
CREATE TABLE daily_observations (
  station_id TEXT NOT NULL REFERENCES stations(id),
  day INTEGER NOT NULL,
  snow_depth_max REAL,
  snow_depth_max_quality INTEGER,
  snow_depth_max_status TEXT NOT NULL,
  snowfall_24h_max REAL,
  snowfall_24h_max_quality INTEGER,
  snowfall_24h_max_status TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('hourly','daily')),
  PRIMARY KEY (station_id, day)
) WITHOUT ROWID;
CREATE INDEX daily_observations_day ON daily_observations(day);

CREATE TABLE daily_ingests (
  day INTEGER PRIMARY KEY,
  checked_for INTEGER NOT NULL,
  manifest TEXT NOT NULL
);

-- Each daily correction check can resume its validated immutable raw files.
CREATE TABLE daily_staging (
  checked_for INTEGER NOT NULL,
  day INTEGER NOT NULL,
  kind TEXT NOT NULL,
  hash TEXT,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (checked_for, day, kind)
) WITHOUT ROWID;

-- Seed the two JMA daily maxima from already published 24:00 hourly files.
-- A suspended file has a JSON null in the hourly manifest. An absent station
-- in a published file is a missing reading.
WITH maxima AS (
  SELECT o.*, o.extras->>'$.mxsnc[0]' AS depth, o.extras->>'$.mxsnc[1]' AS dq,
    o.extras->>'$.sndall[14]' AS snow, o.extras->>'$.sndall[15]' AS sq,
    json_type(h.manifest,'$.mxsnc') AS depth_file, json_type(h.manifest,'$.sndall') AS snow_file
  FROM ingest_hours h JOIN observations o ON o.observed_at=h.observed_at
  WHERE (h.observed_at + 32400000) % 86400000 = 0
    AND h.observed_at > (unixepoch('now') - 30 * 86400) * 1000
)
INSERT INTO daily_observations
SELECT station_id, observed_at - 86400000, depth, dq,
  CASE WHEN depth_file='null' THEN 'out_of_season' WHEN dq=0 THEN 'not_observed'
       WHEN depth IS NOT NULL THEN 'observed'
       WHEN dq IN (4,5,8) AND snow_depth_status='no_phenomenon' THEN 'no_phenomenon' ELSE 'missing' END,
  snow, sq,
  CASE WHEN snow_file='null' THEN 'out_of_season' WHEN sq=0 THEN 'not_observed'
       WHEN snow IS NOT NULL THEN 'observed' ELSE 'missing' END,
  fetched_at,published_at,'hourly' FROM maxima;
