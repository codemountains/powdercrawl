WITH latest AS (
  SELECT observed_at AS hour FROM observations
  WHERE observed_at <= unixepoch() * 1000 AND observed_at > unixepoch('now', '-14 days') * 1000
  ORDER BY observed_at DESC
  LIMIT 1
)
SELECT
  100.0 * count(CASE WHEN snow_depth_quality IN (5, 8)
    AND (snow_depth_status = 'no_phenomenon' OR (snow_depth_status = 'observed' AND snow_depth IS NOT NULL))
    THEN 1 END) /
    nullif(count(CASE WHEN coalesce(snow_depth_status, 'missing') NOT IN ('out_of_season', 'not_observed') THEN 1 END), 0) AS depth,
  100.0 * count(CASE WHEN snowfall_24h_quality IN (5, 8)
    AND snowfall_24h_status = 'observed' AND snowfall_24h IS NOT NULL THEN 1 END) /
    nullif(count(CASE WHEN coalesce(snowfall_24h_status, 'missing') NOT IN ('out_of_season', 'not_observed') THEN 1 END), 0) AS snowfall
FROM latest CROSS JOIN stations s
LEFT JOIN observations o ON o.station_id = s.id AND o.observed_at = latest.hour
WHERE s.is_active = 1 AND s.snow_id IS NOT NULL
