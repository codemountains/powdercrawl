# Hourly ingest

Cron triggers fetch JMA's hourly CSV files and AMeDAS JSON, store the original files in R2, and publish normalized rows to D1. A user sees the result as new values and times on every page.

## Sub-features

- `ingest-hourly`: the `0,5,10,53,55 * * * *` cron writes `observations` and the precipitation and weather rows.
- `ingest-snowfall`: the `7,20,27,30,40,47,50,54 * * * *` cron writes `hourly_snowfall`.
- `ingest-publish`: pages and MCP show the new `observedAt`, `fetchedAt`, and `publishedAt`.
- `ingest-idempotent`: running the same hour again leaves the row counts unchanged.

## How to get to it (user POV)

- Users never trigger it. They see its result on the Observation and update table (`観測と更新`) of a station page.
- An operator triggers it locally through `/cdn-cgi/local/scheduled`.

## Driving it with pc.mjs

Preconditions:

- The instance has launched, and JMA has published the previous full hour.

- **Run.** Run `node $S ingest`. Both crons answer `200 ok`, and the command prints the row count and the latest time.
- **Rows.** Run `node $S sql "SELECT count(*) AS n, max(observed_at) AS t FROM observations"` and `node $S sql "SELECT count(*) AS n FROM hourly_snowfall"`. Both counts are above 0.
- **Idempotent.** Run `node $S ingest` again. The counts from the previous step are unchanged.
- **Published.** Run `node $S fetch /en/stations/48141.md`. The reference time equals `max(observed_at)` in JST.

## Gotchas

- Upstream failures show up only in the wrangler log at `.tmp/verify-runs/$PC_RUN/wrangler.log`. The crons can still answer 200. Check the rows, not only the status.
- Daily, season, and upper-air crons follow other schedules (`wrangler.jsonc`). Trigger them with the cron URL and a `time` inside their publication window (`packages/snow-data/src/jma/release-slots.ts`).
