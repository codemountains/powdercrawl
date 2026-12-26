-- One alert per dataset and reason, even if the source changes format nationwide.
-- Show a station to investigate without exporting raw data or unbounded labels.
-- JMA publishes relative humidity slightly above 100%, e.g. 102% at Fujisan. It is stored
-- as reported and needs no action, so it stays in jma_issues without firing the alert.
WITH affected AS (
  SELECT i.dataset, j.value->>'reason' AS reason, j.value->>'stationId' AS station
  FROM jma_issues i, json_each(i.details) j
  WHERE i.resolved_at IS NULL
    AND i.detected_at >= unixepoch('now', '-24 hours') * 1000
    AND (i.partial = 1 OR i.detected_at >= unixepoch('now', '-15 minutes') * 1000)
    AND (i.dataset = 'weather' AND j.value->>'element' = 'humidity' AND j.value->>'reason' = 'range'
         AND j.value->>'$.raw[0]' > 100) IS NOT TRUE
)
SELECT dataset, reason, min(CASE WHEN station GLOB '[0-9][0-9][0-9][0-9][0-9]' THEN station ELSE 'unknown' END) AS example_station,
       count(DISTINCT station) AS stations
FROM affected
GROUP BY dataset, reason
UNION ALL
SELECT 'none', 'none', 'none', 0 WHERE NOT EXISTS (SELECT 1 FROM affected)
