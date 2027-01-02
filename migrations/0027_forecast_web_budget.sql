-- Count web reservations separately so that crawled pages cannot spend the calls kept for MCP.
ALTER TABLE forecast_budget ADD COLUMN web_hour_calls INTEGER NOT NULL DEFAULT 0;
ALTER TABLE forecast_budget ADD COLUMN web_day_calls INTEGER NOT NULL DEFAULT 0;
