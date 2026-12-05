-- D1 parameters contain the station number and the selected range in Unix milliseconds.
WITH RECURSIVE bounds AS (
  SELECT max(CAST(?2 AS INTEGER), unixepoch('now', '-14 days') * 1000 + 1) AS earliest,
         min(CAST(?3 AS INTEGER), unixepoch() * 1000) AS latest
), slots(hour) AS (
  SELECT ((earliest + 3599999) / 3600000) * 3600000 FROM bounds
  WHERE ((earliest + 3599999) / 3600000) * 3600000 <= latest
  UNION ALL
  SELECT hour + 3600000 FROM slots, bounds WHERE hour + 3600000 <= latest
)
SELECT hour AS time,
  CASE WHEN o.snow_depth_status = 'observed' AND o.snow_depth_quality IN (5, 8) THEN o.snow_depth END AS depth,
  CASE WHEN o.snowfall_24h_status = 'observed' AND o.snowfall_24h_quality IN (5, 8) THEN o.snowfall_24h END AS snowfall
FROM slots
LEFT JOIN observations o ON o.station_id = ?1 AND o.observed_at = slots.hour
ORDER BY hour
