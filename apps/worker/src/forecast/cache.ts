import { HOUR, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import type { Env } from '../env';
import { requestRecord } from '../observability';
import { forecastDigest } from '../web/cache';
import {
  type Forecast,
  type ForecastInput,
  type Model,
  type ModelForecast,
  type ModelInput,
  validData,
} from './provider';
import { combineForecasts } from './result';
import { availability, outdated } from './updates';

// Bound reuse by the fastest component even when model availability metadata is missing.
const maxAge: Record<Model, number> = {
  jma_seamless: 3 * HOUR,
  ecmwf_ifs: 6 * HOUR,
  gfs_seamless: 6 * HOUR,
  icon_seamless: 6 * HOUR,
};

export async function cachedForecast(
  env: Env,
  request: Request,
  input: ForecastInput,
  now: number,
  reserve: (count: number) => Promise<void>,
  load: (single: ModelInput) => Promise<ModelForecast>,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Forecast> {
  const record = requestRecord(request);
  const reader = { rowsRead: 0 };
  record.readers.push(reader);
  const { models, ...selection } = input;
  const digest = await forecastDigest(env, request, now, JSON.stringify(selection), reader);
  const keys = models.map((model) => 'forecast:v3:' + digest + ':' + model);
  const kv = env.FORECAST_CACHE;
  const [entries, times] = await Promise.all([
    kv.get<ModelForecast>(keys, 'json').catch(() => {
      console.warn(JSON.stringify({ operation: 'forecast.cache_read_error' }));
      return new Map<string, ModelForecast>();
    }),
    availability(kv),
  ]);

  const day = jstDayStart(now);
  const parts = models.map((model, i) => {
    const single: ModelInput = { ...selection, models: [model] };
    const entry = entries.get(keys[i]);
    const fetched = entry && Date.parse(entry.fetchedAt);
    const hit =
      entry &&
      fetched != null &&
      fetched >= day &&
      fetched <= now &&
      now - fetched < maxAge[model] &&
      !outdated(times, model, fetched, now) &&
      validData(entry.data, single, now);
    return { single, key: keys[i], model, cached: hit ? entry : null };
  });
  const misses = parts.filter((part) => !part.cached).length;
  record.cache = misses ? 'miss' : 'hit';
  if (misses) await reserve(misses);

  // Wait for every model, even if one fails, so each success is cached. A retry then needs only the missing models.
  const results = await Promise.allSettled(
    parts.map(async ({ single, key, model, cached }): Promise<ModelForecast> => {
      if (cached) return cached;
      const { source, fetchedAt, data } = await load(single);
      const entry = { source, fetchedAt, data };
      ctx.waitUntil(
        kv.put(key, JSON.stringify(entry), { expirationTtl: maxAge[model] / 1000 }).catch(() => {
          console.warn(JSON.stringify({ operation: 'forecast.cache_write_error' }));
        }),
      );
      return entry;
    }),
  );
  // A different model's failure must not hide a quota refusal from the next place.
  for (const result of results) {
    if (result.status === 'rejected' && result.reason?.status === 429) throw result.reason;
  }
  return combineForecasts(
    input,
    results.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    }),
  );
}
