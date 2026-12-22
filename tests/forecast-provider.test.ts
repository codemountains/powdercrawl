import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ForecastError,
  fetchForecast,
  hourly,
  models,
  parseInput,
  seriesKey,
} from '../apps/worker/src/forecast/provider.ts';
import { forecastFixture } from './support/forecast.ts';

const point = { latitude: 36.70003, longitude: 137.83 };
const now = Date.parse('2026-12-21T16:00:00Z');

test('one bounded forecast request has a stable key and preserves exact coordinates and omitted elevation', () => {
  const defaults = parseInput(point);
  assert.deepEqual(defaults, { ...point, forecast_days: 3, models, hourly });
  const reversed = parseInput({
    ...point,
    elevation: undefined,
    models: models.toReversed(),
    hourly: hourly.toReversed(),
  });
  assert.equal(JSON.stringify(defaults), JSON.stringify(reversed));
  for (const bad of [
    null,
    [],
    {},
    { ...point, unknown: 1 },
    { ...point, latitude: '36' },
    { ...point, latitude: 47 },
    { ...point, latitude: NaN },
    { ...point, longitude: 121 },
    { ...point, longitude: null },
    { ...point, elevation: Infinity },
    { ...point, elevation: 4001 },
    { ...point, forecast_days: 2.5 },
    { ...point, forecast_days: 0 },
    { ...point, forecast_days: 8 },
    { ...point, models: 'ecmwf_ifs' },
    { ...point, models: ['jma_seamless', 'jma_seamless'] },
    { ...point, models: [] },
    { ...point, hourly: ['snowfall', 'snowfall'] },
    { ...point, hourly: ['unknown'] },
    { ...point, models: ['best_match'] },
  ]) {
    assert.throws(() => parseInput(bad), RangeError);
  }
});

test('four model response keeps every time, unit, value and unsupported series from the provider', async () => {
  const input = parseInput({ ...point, elevation: 1800, forecast_days: 7 });
  const original = forecastFixture(input, now);
  original.hourly.snowfall_ecmwf_ifs[0] = 2.67;
  original.hourly.temperature_2m_gfs_seamless[0] = -8.2;
  const forecast = await fetchForecast(
    input,
    async (url, init) => {
      assert.ok(url instanceof URL);
      assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
      assert.equal(init?.redirect, 'manual');
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        latitude: '36.70003',
        longitude: '137.83',
        elevation: '1800',
        forecast_days: '7',
        models: 'jma_seamless,ecmwf_ifs,gfs_seamless,icon_seamless',
        hourly: hourly.join(','),
        timezone: 'Asia/Tokyo',
        wind_speed_unit: 'ms',
      });
      return Response.json(original);
    },
    now,
  );
  assert.deepEqual(forecast, {
    request: input,
    source: 'https://open-meteo.com/',
    fetchedAt: '2026-12-22T01:00:00+09:00',
    data: original,
  });
  assert.equal(forecast.data.hourly.time.at(-1), '2026-12-28T23:00');
  assert.equal(forecast.data.latitude, 36.65);
  const key = seriesKey(input, 'jma_seamless', 'freezing_level_height');
  assert.equal(forecast.data.hourly_units[key], 'undefined');
  assert.deepEqual(forecast.data.hourly[key], Array(168).fill(null));
});

test('single model keys have no suffix and elevation defaults to the provider value when omitted', async () => {
  const input = parseInput({ ...point, hourly: ['snowfall'], models: ['jma_seamless'], forecast_days: 1 });
  const { data } = await fetchForecast(
    input,
    async (url) => {
      assert.ok(url instanceof URL);
      assert.equal(url.searchParams.has('elevation'), false);
      return Response.json(forecastFixture(input, now));
    },
    now,
  );
  assert.equal(data.elevation, 728);
  assert.equal(seriesKey(input, 'jma_seamless', 'snowfall'), 'snowfall');
  assert.deepEqual(data.hourly.snowfall.slice(0, 3), [0, null, 1.2]);
});

test('reject missing or malformed series, stale days, unexpected keys, units and times', async () => {
  const input = parseInput({ ...point, hourly: ['snowfall'], models: ['ecmwf_ifs'] });
  const original = forecastFixture(input, now);
  const { time, snowfall } = original.hourly;
  for (const data of [
    null,
    { ...original, latitude: null },
    { ...original, longitude: 181 },
    { ...original, timezone: 'UTC' },
    { ...original, utc_offset_seconds: 0 },
    { ...original, hourly: { time } },
    { ...original, hourly: { time, snowfall_ecmwf_ifs: snowfall } },
    { ...original, hourly: { time, snowfall, extra: snowfall } },
    { ...original, hourly: { time, snowfall: snowfall.slice(0, -1) } },
    { ...original, hourly: { time, snowfall: snowfall.with(0, '0') } },
    { ...original, hourly: { time: time.with(2, time[1]), snowfall } },
    { ...original, hourly_units: { time: 'iso8601', snowfall: 'mm' } },
    { ...original, hourly_units: { time: 'iso8601', snowfall: 'undefined' } },
    forecastFixture(input, now - 86400_000),
  ]) {
    await assert.rejects(
      fetchForecast(input, async () => Response.json(data), now),
      ForecastError,
    );
  }
});

test('upstream failure exposes only the HTTP status and a generic message', async () => {
  const input = parseInput(point);
  await assert.rejects(
    fetchForecast(input, async () => new Response('sensitive', { status: 429 }), now),
    { status: 429, message: 'Open-Meteo forecast unavailable.' },
  );
  for (const fetcher of [
    async () => {
      throw new Error('sensitive');
    },
    async () => Response.redirect('https://example.org/', 302),
    async () => new Response('invalid sensitive json'),
    async () => new Response(' '.repeat(512 * 1024) + JSON.stringify(forecastFixture(input, now))),
  ]) {
    await assert.rejects(fetchForecast(input, fetcher, now), { message: 'Open-Meteo forecast unavailable.' });
  }
});
