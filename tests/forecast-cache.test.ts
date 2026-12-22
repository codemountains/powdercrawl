import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../apps/worker/src/env';
import { cachedForecast } from '../apps/worker/src/forecast/cache';
import { fetchForecast, parseInput } from '../apps/worker/src/forecast/provider';
import { requestRecord } from '../apps/worker/src/observability';
import { fakeD1 } from './support/database';
import { forecastFixture } from './support/forecast';

const point = { latitude: 36.70003, longitude: 137.83 };
const now = Date.parse('2026-12-22T10:00:00+09:00');
const hour = 3600_000;
function setup() {
  const rows = new Map<string, string>();
  const kv = {
    async get(key: string) {
      return JSON.parse(rows.get(key) ?? 'null');
    },
    async put(key: string, value: string, options: KVNamespacePutOptions) {
      assert.equal(options.expirationTtl, 10800);
      rows.set(key, value);
    },
  };
  const DB = fakeD1({
    prepare: () => ({ all: async () => ({ results: [{ version: 1, cache_secret: 'test' }], meta: { rows_read: 1 } }) }),
  });
  const env = { DB, FORECAST_CACHE: kv } as unknown as Env;
  let misses = 0;
  async function run(time: number, params: object = point) {
    const input = parseInput(params);
    const request = new Request('https://powder.example/forecast');
    const forecast = await cachedForecast(env, request, input, time, () => {
      misses++;
      return fetchForecast(input, async () => Response.json(forecastFixture(input, time)), time);
    });
    return { forecast, status: requestRecord(request).cache };
  }
  return { rows, kv, run, misses: () => misses };
}

test('shared forecast reuse is bounded by age, the JST day and the exact selection', async () => {
  const { run, misses, rows } = setup();
  const first = await run(now);
  assert.equal(first.status, 'miss');
  const cached = await run(now + hour, { ...point, models: first.forecast.request.models.toReversed() });
  assert.equal(cached.status, 'hit');
  assert.deepEqual(cached.forecast, first.forecast);
  assert.equal(misses(), 1);
  assert.doesNotMatch(JSON.stringify([...rows]), /36\.70003|137\.83/);
  for (const change of [
    { latitude: 36.7 },
    { elevation: 0 },
    { forecast_days: 2 },
    { hourly: ['snowfall'] },
    { models: ['gfs_seamless'] },
  ]) {
    assert.equal((await run(now + hour, { ...point, ...change })).status, 'miss');
  }
  assert.equal((await run(now + 3 * hour)).status, 'miss');
  assert.equal((await run(now + 13 * hour)).status, 'miss');
  assert.equal((await run(now + 14 * hour)).status, 'miss');
});

test('a ready model invalidates a cached forecast and storage failures do not block retrieval', async (t) => {
  const { run, rows, kv } = setup();
  await run(now);
  rows.set('forecast:availability:v1', JSON.stringify({ jma_msm: now }));
  assert.equal((await run(now + 600_000)).status, 'miss');
  assert.equal((await run(now + 601_000)).status, 'hit');
  t.mock.method(console, 'warn', () => {});
  t.mock.method(kv, 'get', async () => {
    throw new Error('KV unavailable');
  });
  t.mock.method(kv, 'put', async () => {
    throw new Error('KV unavailable');
  });
  assert.equal((await run(now + hour)).status, 'miss');
});
