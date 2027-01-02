import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import limits from './limits.json' with { type: 'json' };

export type ForecastSurface = 'web' | 'mcp';

// Reserve before fetching. A failed fetch may still count at the provider, so reservations are final.
// Staging and production have separate databases and share the Open-Meteo request limits.
// Web pages can spend only part of the hour and day, which keeps the rest for MCP during a crawl.
export async function reserveForecast(
  db: D1Database,
  now: number,
  calls: number,
  production: boolean,
  surface: ForecastSurface,
) {
  if (!Number.isFinite(calls) || !Number.isSafeInteger(calls * 10) || calls < 1) {
    throw new RangeError('Expected forecast calls in tenths, at least one.');
  }
  const limit = production ? limits.production : limits.staging;
  const date = new Date(now);
  const minute = Math.floor(now / 60_000) * 60_000;
  const hour = Math.floor(now / HOUR) * HOUR;
  const day = Math.floor(now / DAY) * DAY;
  const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);

  // One conditional write reserves all four UTC windows together. Charge a delayed request
  // from a previous minute to the newest windows, so it cannot reset them and free calls a second time.
  const { meta } = await db
    .prepare(`UPDATE forecast_budget SET
    minute_at = max(minute_at, ?1),
    minute_calls = round(iif(minute_at >= ?1, minute_calls, 0) + ?5, 1),
    hour_calls = round(iif(minute_at >= ?2, hour_calls, 0) + ?5, 1),
    day_calls = round(iif(minute_at >= ?3, day_calls, 0) + ?5, 1),
    month_calls = round(iif(minute_at >= ?4, month_calls, 0) + ?5, 1),
    web_hour_calls = round(iif(minute_at >= ?2, web_hour_calls, 0) + ?10, 1),
    web_day_calls = round(iif(minute_at >= ?3, web_day_calls, 0) + ?10, 1)
    WHERE id = 1 AND ?5 <= ?6
      AND (minute_at < ?1 OR minute_calls + ?5 <= ?6)
      AND (minute_at < ?2 OR hour_calls + ?5 <= ?7)
      AND (minute_at < ?3 OR day_calls + ?5 <= ?8)
      AND (minute_at < ?4 OR month_calls + ?5 <= ?9)
      AND (?10 = 0 OR minute_at < ?2 OR web_hour_calls + ?10 <= ?11)
      AND (?10 = 0 OR minute_at < ?3 OR web_day_calls + ?10 <= ?12)`)
    .bind(
      minute,
      hour,
      day,
      month,
      calls,
      limit.minute,
      limit.hour,
      limit.day,
      limit.month,
      surface === 'web' ? calls : 0,
      limit.webHour,
      limit.webDay,
    )
    .run();
  return { allowed: meta.changes === 1, rowsRead: meta.rows_read, rowsWritten: meta.rows_written };
}
