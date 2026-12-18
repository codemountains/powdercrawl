-- A copy of each published hour's 1-hour snowfall, keyed by station, so a period total reads one
-- row per hour instead of one per station and hour. The triggers rebuild it whenever a digest is
-- written, including by the previous Worker while a release switches traffic.
ALTER TABLE hourly_snowfall_ingests ADD COLUMN readings TEXT;

CREATE TRIGGER hourly_snowfall_readings_added AFTER INSERT ON hourly_snowfall_ingests
WHEN NEW.digest IS NOT NULL BEGIN
  UPDATE hourly_snowfall_ingests SET readings = (
    SELECT json_group_object(station_id, json_array(value, quality, state))
    FROM hourly_snowfall WHERE observed_at = NEW.observed_at
  ) WHERE observed_at = NEW.observed_at;
END;
CREATE TRIGGER hourly_snowfall_readings_revised AFTER UPDATE OF digest ON hourly_snowfall_ingests
WHEN NEW.digest IS NOT NULL BEGIN
  UPDATE hourly_snowfall_ingests SET readings = (
    SELECT json_group_object(station_id, json_array(value, quality, state))
    FROM hourly_snowfall WHERE observed_at = NEW.observed_at
  ) WHERE observed_at = NEW.observed_at;
END;

UPDATE hourly_snowfall_ingests SET readings = (
  SELECT json_group_object(f.station_id, json_array(f.value, f.quality, f.state))
  FROM hourly_snowfall f WHERE f.observed_at = hourly_snowfall_ingests.observed_at
) WHERE digest IS NOT NULL;
