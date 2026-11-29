CREATE TABLE stations (
  id TEXT PRIMARY KEY,
  snow_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kana TEXT NOT NULL,
  name_en TEXT NOT NULL,
  address TEXT NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  elevation REAL NOT NULL,
  prefecture_id TEXT NOT NULL,
  region_id TEXT NOT NULL,
  elements TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
) WITHOUT ROWID;
CREATE INDEX stations_prefecture ON stations(prefecture_id,active);
CREATE INDEX stations_region ON stations(region_id,active);
CREATE TABLE station_master (
  id INTEGER PRIMARY KEY CHECK(id=1),
  digest TEXT NOT NULL,
  version TEXT NOT NULL, -- AMeDAS and snow archive effective dates, YYYYMMDD/YYYYMMDD
  checked_at INTEGER NOT NULL
);
