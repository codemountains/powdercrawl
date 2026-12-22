import { HOUR, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import type { Env } from '../env';
import { requestRecord } from '../observability';
import { forecastDigest } from '../web/cache';
import type { Forecast, ForecastInput } from './provider';
import { outdated } from './updates';

// Bound reuse even when the metadata feed is unavailable. The upstream period starts at midnight JST.
const maxAge = 3 * HOUR;

export async function cachedForecast(
  env: Env,
  request: Request,
  input: ForecastInput,
  now: number,
  load: () => Promise<Forecast>,
): Promise<Forecast> {
  const record = requestRecord(request);
  const reader = { rowsRead: 0 };
  record.readers.push(reader);
  const key = 'forecast:v1:' + (await forecastDigest(env, request, now, JSON.stringify(input), reader));
  const kv = env.FORECAST_CACHE;
  const cached = await kv.get<Omit<Forecast, 'request'>>(key, 'json').catch(() => {
    console.warn(JSON.stringify({ operation: 'forecast.cache_read_error' }));
    return null;
  });
  if (cached) {
    const fetched = Date.parse(cached.fetchedAt);
    const forecast = { ...cached, request: input };
    if (
      fetched >= jstDayStart(now) &&
      fetched <= now &&
      now - fetched < maxAge &&
      !(await outdated(kv, forecast, now))
    ) {
      record.cache = 'hit';
      return forecast;
    }
  }
  record.cache = 'miss';
  const result = await load();
  // Do not persist the requested coordinates or client identity in the shared entry.
  const { source, fetchedAt, data } = result;
  await kv.put(key, JSON.stringify({ source, fetchedAt, data }), { expirationTtl: maxAge / 1000 }).catch(() => {
    // A failed write must not discard a valid upstream result.
    console.warn(JSON.stringify({ operation: 'forecast.cache_write_error' }));
  });
  return result;
}
