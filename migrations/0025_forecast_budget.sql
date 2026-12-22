-- Each environment reserves its share of the provider quota without storing request data.
CREATE TABLE forecast_budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  minute_at INTEGER NOT NULL,
  minute_calls INTEGER NOT NULL,
  hour_calls INTEGER NOT NULL,
  day_calls INTEGER NOT NULL,
  month_calls INTEGER NOT NULL
);
INSERT INTO forecast_budget VALUES (1, 0, 0, 0, 0, 0);
