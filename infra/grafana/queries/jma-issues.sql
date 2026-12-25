-- One alert per dataset and reason, even if the source changes format nationwide.
-- Show a station to investigate without exporting raw data or unbounded labels.
WITH affected AS (
  SELECT i.dataset, j.value->>'reason' AS reason, j.value->>'stationId' AS station
  FROM jma_issues i, json_each(i.details) j
  WHERE i.resolved_at IS NULL
    AND i.detected_at >= unixepoch('now', '-24 hours') * 1000
    AND (i.partial = 1 OR i.detected_at >= unixepoch('now', '-15 minutes') * 1000)
)
SELECT dataset, reason, min(CASE WHEN station GLOB '[0-9][0-9][0-9][0-9][0-9]' THEN station ELSE 'unknown' END) AS example_station,
       count(DISTINCT station) AS stations
FROM affected
GROUP BY dataset, reason
UNION ALL
SELECT 'none', 'none', 'none', 0 WHERE NOT EXISTS (SELECT 1 FROM affected)
