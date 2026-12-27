-- The Worker resets the stored count on the first reservation of the new UTC day.
SELECT CASE WHEN minute_at >= unixepoch('now', 'start of day') * 1000
            THEN day_calls * 100.0 / ?1
            ELSE 0 END AS used_pct
FROM forecast_budget
WHERE id = 1
