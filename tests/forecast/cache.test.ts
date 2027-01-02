import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import { cachedForecast } from '../../apps/worker/src/forecast/cache';
import {
  cloudCoverVariables,
  fetchForecast,
  type Model,
  models,
  parseInput,
} from '../../apps/worker/src/forecast/provider';
import { requestRecord } from '../../apps/worker/src/observability';
import { fakeD1 } from '../support/database';
import { forecastFixture } from '../support/forecast';

const point = { latitude: 36.70003, longitude: 137.83 };
const now = Date.parse('2026-12-22T10:00:00+09:00');
const hour = 3600_000;
const minute = 60_000;
const availabilityKey = 'forecast:availability:v1';
function setup() {
  const rows = new Map<string, string>();
  const writes: [string, number | undefined][] = [];
  const read = (key: string) => JSON.parse(rows.get(key) ?? 'null');
  const kv = {
    async get(key: string | string[]) {
      return typeof key === 'string' ? read(key) : new Map(key.map((k) => [k, read(k)]));
    },
    async put(key: string, value: string, options: KVNamespacePutOptions) {
      writes.push([key.split(':').at(-1)!, options.expirationTtl]);
      rows.set(key, value);
    },
  };
  const DB = fakeD1({
    prepare: () => ({ all: async () => ({ results: [{ version: 1, cache_secret: 'test' }], meta: { rows_read: 1 } }) }),
  });
  const env = { DB, FORECAST_CACHE: kv } as unknown as Env;
  const reservations: number[] = [];
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) };
  async function run(time: number, params: object = point, upstreamTime = time) {
    const input = parseInput(params);
    const request = new Request('https://powder.example/forecast');
    const loads: Model[] = [];
    const forecast = await cachedForecast(
      env,
      request,
      input,
      time,
      async (count) => {
        reservations.push(count);
      },
      (single) => {
        assert.equal(single.models.length, 1);
        loads.push(single.models[0]);
        const data = forecastFixture(single, upstreamTime);
        if (single.hourly.includes('snowfall')) data.hourly.snowfall[2] = (upstreamTime - now) / hour;
        return fetchForecast(single, async () => Response.json(data), upstreamTime);
      },
      ctx,
    );
    await Promise.all(pending);
    return { forecast, status: requestRecord(request).cache, loads };
  }
  return { env, rows, kv, run, reservations, writes };
}

test('each model shares one cache entry across selections without leaking the requested coordinates', async () => {
  const { run, reservations, rows, writes } = setup();
  const first = await run(now);
  assert.equal(first.status, 'miss');
  assert.deepEqual(first.loads, models);
  assert.deepEqual(first.forecast.data.daily.time, ['2026-12-22', '2026-12-23', '2026-12-24']);
  for (const [i, model] of models.entries()) {
    const key = `snowfall_sum_${model}` as const;
    assert.equal(first.forecast.data.daily_units[key], 'cm');
    assert.deepEqual(first.forecast.data.daily[key], [[-0.02, 0, null, 3.89][i], 1.23, 2.23]);
  }
  assert.deepEqual(writes, [
    ['jma_seamless', 10800],
    ['ecmwf_ifs', 21600],
    ['gfs_seamless', 21600],
    ['icon_seamless', 21600],
  ]);
  const cached = await run(now + hour, { ...point, models: models.toReversed() });
  assert.equal(cached.status, 'hit');
  assert.deepEqual(cached.forecast, first.forecast);
  const solo = await run(now + hour, { ...point, models: ['gfs_seamless'] });
  assert.equal(solo.status, 'hit');
  assert.deepEqual(solo.forecast.data.hourly.snowfall, first.forecast.data.hourly.snowfall_gfs_seamless);
  assert.equal(solo.forecast.data.hourly.snowfall_gfs_seamless, undefined);
  assert.deepEqual(solo.forecast.data.daily.snowfall_sum, first.forecast.data.daily.snowfall_sum_gfs_seamless);
  assert.equal(solo.forecast.data.daily.snowfall_sum_gfs_seamless, undefined);
  assert.deepEqual(reservations, [4]);
  assert.equal(rows.size, 4);
  assert.doesNotMatch(JSON.stringify([...rows]), /36\.70003|137\.83/);
  for (const change of [{ latitude: 36.7 }, { elevation: 0 }, { forecast_days: 2 }, { hourly: ['snowfall'] }]) {
    assert.deepEqual((await run(now + hour, { ...point, ...change })).loads, models);
  }
});

test('cloud cover cache entries depend on the selected layers, not their order', async () => {
  const { run, reservations } = setup();
  const { forecast } = await run(now, { ...point, hourly: cloudCoverVariables });
  for (const model of models) {
    for (const variable of cloudCoverVariables) {
      const key = `${variable}_${model}` as const;
      assert.equal(forecast.data.hourly_units[key], '%');
      assert.deepEqual(forecast.data.hourly[key].slice(0, 3), [null, 0, 100]);
    }
  }
  const reordered = await run(now, { ...point, hourly: cloudCoverVariables.toReversed() });
  assert.equal(reordered.status, 'hit');
  assert.deepEqual(reordered.forecast, forecast);
  assert.equal((await run(now, { ...point, hourly: ['cloud_cover', 'cloud_cover_low'] })).status, 'miss');
  assert.deepEqual(reservations, [4, 4]);
});

test('JMA expires after three hours, the others after six, and every model expires at midnight JST', async () => {
  const { run, reservations } = setup();
  await run(now);
  assert.equal((await run(now + 3 * hour - 1)).status, 'hit');
  const refreshed = await run(now + 3 * hour);
  assert.deepEqual(refreshed.loads, ['jma_seamless']);
  const { data, fetchedAt } = refreshed.forecast;
  assert.equal(data.hourly.snowfall_jma_seamless[2], 3);
  assert.equal(data.hourly.snowfall_ecmwf_ifs[2], 0);
  assert.equal(data.hourly.snowfall_gfs_seamless[1], null);
  assert.equal(data.modelMetadata?.jma_seamless?.fetchedAt, '2026-12-22T13:00:00+09:00');
  assert.equal(fetchedAt, '2026-12-22T10:00:00+09:00');
  assert.equal((await run(now + 6 * hour - 1)).status, 'hit');
  assert.deepEqual((await run(now + 6 * hour)).loads, models);
  await run(now + 13 * hour);
  const midnight = await run(now + 14 * hour);
  assert.deepEqual(midnight.loads, models);
  assert.equal(midnight.forecast.data.hourly.time[0], '2026-12-23T00:00');
  assert.equal(midnight.forecast.data.daily.time[0], '2026-12-23');
  assert.deepEqual(reservations, [4, 1, 4, 4, 4]);
});

test('only releases that have propagated refresh their model, including either component of a seamless model', async () => {
  const { run, rows, reservations, writes } = setup();
  await run(now);
  rows.set(availabilityKey, JSON.stringify({ jma_msm: now, ncep_gfs025: now + minute, ecmwf_ifs: now + minute }));
  assert.equal((await run(now + 10 * minute - 1)).status, 'hit');
  assert.deepEqual((await run(now + 10 * minute)).loads, ['jma_seamless']);
  assert.deepEqual((await run(now + 11 * minute)).loads, ['ecmwf_ifs', 'gfs_seamless']);
  assert.equal((await run(now + 12 * minute)).status, 'hit');
  rows.set(availabilityKey, JSON.stringify({ jma_gsm: now + 15 * minute, dwd_icon_global_native: now + 15 * minute }));
  assert.deepEqual((await run(now + 25 * minute, { ...point, models: ['icon_seamless'] })).loads, ['icon_seamless']);
  assert.deepEqual((await run(now + 26 * minute)).loads, ['jma_seamless']);
  assert.deepEqual(reservations, [4, 1, 2, 1, 1]);
  assert.equal(writes.length, 9);
});

test('a response spanning a JST date change never aligns values with the wrong day', async () => {
  const { run } = setup();
  await run(now + 13 * hour, { ...point, models: ['jma_seamless'] });
  await assert.rejects(run(now + 14 * hour - 1, point, now + 14 * hour), /hours do not match/);
  assert.deepEqual((await run(now + 14 * hour + 1)).loads, ['jma_seamless']);
});

test('malformed, future or mismatched cache entries are fetched again', async () => {
  const { run, rows } = setup();
  const jma = { ...point, models: ['jma_seamless'] };
  await run(now, jma);
  const [key, stored] = [...rows][0];
  const entry = JSON.parse(stored);
  for (const bad of [
    {},
    { ...entry, fetchedAt: 'invalid' },
    { ...entry, fetchedAt: '2026-12-22T10:00:02+09:00' },
    { ...entry, data: null },
    { ...entry, data: { ...entry.data, daily: undefined, daily_units: undefined } },
    { ...entry, data: { ...entry.data, hourly: { time: entry.data.hourly.time } } },
  ]) {
    rows.set(key, JSON.stringify(bad));
    assert.deepEqual((await run(now + 1000, jma)).loads, ['jma_seamless'], JSON.stringify(bad).slice(0, 80));
    assert.equal((await run(now + 1000, jma)).status, 'hit');
  }
});

test('storage failures do not block a valid forecast', async (t) => {
  const { run, kv } = setup();
  t.mock.method(console, 'warn', () => {});
  t.mock.method(kv, 'get', async () => {
    throw new Error('KV unavailable');
  });
  t.mock.method(kv, 'put', async () => {
    throw new Error('KV unavailable');
  });
  assert.deepEqual((await run(now + hour)).loads, models);
});

test('a slow cache write does not delay the forecast', async (t) => {
  const { env } = setup();
  const write = Promise.withResolvers<void>();
  t.mock.method(env.FORECAST_CACHE, 'put', () => write.promise);
  const pending: Promise<unknown>[] = [];
  const forecast = await cachedForecast(
    env,
    new Request('https://powder.example/forecast'),
    parseInput({ ...point, models: ['jma_seamless'] }),
    now,
    async () => {},
    (single) => fetchForecast(single, async () => Response.json(forecastFixture(single, now)), now),
    { waitUntil: (promise) => pending.push(promise) },
  );
  assert.equal(forecast.fetchedAt, '2026-12-22T10:00:00+09:00');
  assert.equal(pending.length, 1);
  write.resolve();
  await Promise.all(pending);
});
