-- Hours since the newest stored AMeDAS map weather. Each hour's map is fetched at :54, with retries.
SELECT (unixepoch() * 1000 - observed_at) / 3600000.0 AS age_hours
FROM hourly_weather
WHERE observed_at <= unixepoch() * 1000
ORDER BY observed_at DESC
LIMIT 1
