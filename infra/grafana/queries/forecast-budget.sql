-- The Worker resets the stored counts on the first reservation of the new UTC day.
-- Report whichever daily allowance is closer to its limit: the shared one or the web share.
SELECT CASE WHEN minute_at >= unixepoch('now', 'start of day') * 1000
            THEN max(day_calls * 100.0 / ?1, web_day_calls * 100.0 / ?2)
            ELSE 0 END AS used_pct
FROM forecast_budget
WHERE id = 1
