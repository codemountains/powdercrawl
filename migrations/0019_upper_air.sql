-- Upper-air releases move independently of surface and snow data.
ALTER TABLE web_revision ADD COLUMN upper_air_version INTEGER NOT NULL DEFAULT 0;
CREATE TABLE upper_air_start (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  first_reference INTEGER NOT NULL
);

CREATE TABLE upper_air_stations (
  wmo_id TEXT PRIMARY KEY,
  bulletin_number INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL,
  name_en TEXT NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL
) WITHOUT ROWID;

CREATE TABLE upper_air_reports (
  report_id TEXT PRIMARY KEY,
  wmo_id TEXT NOT NULL REFERENCES upper_air_stations(wmo_id),
  reference_at INTEGER NOT NULL,
  launch_at INTEGER,
  bulletin TEXT NOT NULL,
  bbb TEXT NOT NULL,
  update_sequence INTEGER NOT NULL,
  cache_modified_at INTEGER NOT NULL,
  source_url TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  body_digest TEXT NOT NULL,
  decoder_version INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;
CREATE INDEX upper_air_report_expiry ON upper_air_reports(reference_at);

-- A missing row means no standard level. A missing field is NULL.
CREATE TABLE upper_air_levels (
  report_id TEXT NOT NULL REFERENCES upper_air_reports(report_id) ON DELETE CASCADE,
  pressure_hpa INTEGER NOT NULL CHECK (pressure_hpa IN (850, 700, 500)),
  offset_seconds INTEGER,
  temperature_centi_k INTEGER,
  height_gpm INTEGER,
  wind_direction_deg INTEGER CHECK (wind_direction_deg BETWEEN 0 AND 360),
  wind_speed_tenths INTEGER,
  PRIMARY KEY (report_id, pressure_hpa)
) WITHOUT ROWID;

-- Switching one pointer publishes an entire sounding, never a mix of revisions.
CREATE TABLE upper_air_current (
  reference_at INTEGER NOT NULL,
  wmo_id TEXT NOT NULL REFERENCES upper_air_stations(wmo_id),
  report_id TEXT NOT NULL REFERENCES upper_air_reports(report_id),
  published_at INTEGER NOT NULL,
  PRIMARY KEY (reference_at, wmo_id)
) WITHOUT ROWID;
CREATE INDEX upper_air_station_history ON upper_air_current(wmo_id, reference_at);
CREATE TRIGGER upper_air_published AFTER INSERT ON upper_air_current
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;
CREATE TRIGGER upper_air_changed AFTER UPDATE OF report_id ON upper_air_current
WHEN OLD.report_id <> NEW.report_id
BEGIN
  UPDATE web_revision SET upper_air_version = upper_air_version + 1 WHERE id = 1;
END;

INSERT INTO upper_air_stations(wmo_id,bulletin_number,name,name_en,latitude,longitude) VALUES
  ('47401',60,'稚内','Wakkanai',45.415,141.6786),
  ('47412',61,'札幌','Sapporo',43.06,141.3286),
  ('47418',62,'釧路','Kushiro',42.9531,144.4376),
  ('47582',63,'秋田','Akita',39.7172,140.0994),
  ('47600',64,'輪島','Wajima',37.3914,136.8953),
  ('47646',65,'館野','Tateno',36.0571,140.1267),
  ('47678',66,'八丈島','Hachijojima',33.1222,139.7792),
  ('47741',67,'松江','Matsue',35.4578,133.066),
  ('47778',68,'潮岬','Shionomisaki',33.4502,135.7573),
  ('47807',69,'福岡','Fukuoka',33.5823,130.3769),
  ('47827',70,'鹿児島','Kagoshima',31.555,130.5486),
  ('47909',71,'名瀬／本茶峠','Naze',28.3933,129.5519),
  ('47918',72,'石垣島','Ishigakijima',24.3369,124.1647),
  ('47945',73,'南大東島','Minamidaitojima',25.8292,131.2286),
  ('47971',74,'父島','Chichijima',27.0922,142.1914),
  ('47991',75,'南鳥島','Minamitorishima',24.2894,153.9836);
