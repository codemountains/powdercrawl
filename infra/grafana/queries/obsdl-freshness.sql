-- From 05:50 JST (30 minutes after the retry), yesterday's complete CSV must be present.
-- Before that deadline the previous reporting day remains due, including across JST midnight.
SELECT NOT EXISTS (
  SELECT 1 FROM obsdl_days
  WHERE day = unixepoch('now', '+9 hours', '-5 hours', '-50 minutes', 'start of day', '-1 day', '-9 hours') * 1000
) AS overdue
