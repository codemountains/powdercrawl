import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cloudCoverVariables,
  fetchForecast,
  hourly,
  type Model,
  type ModelInput,
  models,
  parseInput,
  seriesKey,
  UpstreamError,
  validData,
} from '../../apps/worker/src/forecast/provider.ts';
import { forecastFixture } from '../support/forecast.ts';

const point = { latitude: 36.70003, longitude: 137.83 };
const now = Date.parse('2026-12-21T16:00:00Z');
const single = (model: Model, params: object = {}): ModelInput => ({
  ...parseInput({ ...point, ...params }),
  models: [model],
});

test('one bounded forecast request has a stable key and preserves exact coordinates and omitted elevation', () => {
  const defaults = parseInput(point);
  assert.deepEqual(defaults, { ...point, forecast_days: 3, models, hourly: hourly.slice(0, 10) });
  assert.ok(defaults.hourly.every((variable) => !variable.endsWith('hPa') && !variable.startsWith('cloud_cover')));
  const reversed = parseInput({
    ...point,
    elevation: undefined,
    models: models.toReversed(),
    hourly: hourly.toReversed(),
  });
  assert.equal(JSON.stringify(parseInput({ ...point, hourly })), JSON.stringify(reversed));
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
    { ...point, hourly: ['temperature_925hPa'] },
    { ...point, hourly: ['unknown'] },
    { ...point, models: ['best_match'] },
  ]) {
    assert.throws(() => parseInput(bad), RangeError);
  }
});

test('a response keeps every time, unit, value and unsupported series from the provider', async () => {
  const input = single('jma_seamless', { elevation: 1800, forecast_days: 7, hourly });
  const original = forecastFixture(input, now);
  original.hourly.snowfall[0] = 2.67;
  original.hourly.temperature_2m[0] = -8.2;
  original.hourly.temperature_850hPa[0] = -9.4;
  original.hourly.temperature_700hPa[0] = -18.3;
  original.hourly.temperature_500hPa[0] = -35.1;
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
        models: 'jma_seamless',
        hourly: hourly.join(','),
        daily: 'snowfall_sum',
        timezone: 'Asia/Tokyo',
        wind_speed_unit: 'ms',
      });
      return Response.json(original);
    },
    now,
  );
  assert.deepEqual(forecast, {
    source: 'https://open-meteo.com/',
    fetchedAt: '2026-12-22T01:00:00+09:00',
    data: original,
  });
  assert.equal(forecast.data.hourly.time.at(-1), '2026-12-28T23:00');
  assert.equal(forecast.data.daily.time.at(-1), '2026-12-28');
  assert.equal(forecast.data.daily.snowfall_sum[0], -0.02);
  assert.equal(forecast.data.daily_units.snowfall_sum, 'cm');
  assert.equal(forecast.data.latitude, 36.65);
  assert.equal(forecast.data.hourly_units.freezing_level_height, 'undefined');
  assert.deepEqual(forecast.data.hourly.freezing_level_height, Array(168).fill(null));
});

test('cloud cover preserves percentages and gaps and rejects mismatched series', async () => {
  const input = single('icon_seamless', { forecast_days: 7, hourly: cloudCoverVariables });
  const original = forecastFixture(input, now);
  original.hourly.cloud_cover_low[3] = 12.345;
  original.hourly.cloud_cover_mid.fill(null, 142);
  original.hourly.cloud_cover_high.fill(null);
  original.hourly_units.cloud_cover_high = 'undefined';
  const { data } = await fetchForecast(input, async () => Response.json(original), now);
  assert.deepEqual(data, original);
  assert.deepEqual(data.hourly.cloud_cover.slice(0, 3), [null, 0, 100]);
  const { hourly, hourly_units } = original;
  for (const invalid of [
    { hourly: { ...hourly, cloud_cover: hourly.cloud_cover.slice(1) } },
    { hourly: { ...hourly, cloud_cover_icon_seamless: hourly.cloud_cover } },
    { hourly_units: { ...hourly_units, cloud_cover_low: 'undefined' } },
    { hourly_units: { ...hourly_units, cloud_cover_mid: 'cm' } },
  ]) {
    assert.equal(validData({ ...original, ...invalid }, input, now), false);
  }
});

test('single model keys have no suffix and elevation defaults to the provider value when omitted', async () => {
  const input = single('jma_seamless', { hourly: ['snowfall'], forecast_days: 1 });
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
  assert.equal(seriesKey(parseInput(point), 'jma_seamless', 'snowfall'), 'snowfall_jma_seamless');
  assert.deepEqual(data.hourly.snowfall.slice(0, 3), [0, null, 1.2]);
});

test('reject missing or malformed series, stale days, unexpected keys, units and times', async () => {
  const input = single('ecmwf_ifs', { hourly: ['snowfall'] });
  const original = forecastFixture(input, now);
  const { time, snowfall } = original.hourly;
  const { daily, daily_units } = original;
  for (const data of [
    null,
    { ...original, latitude: null },
    { ...original, longitude: 181 },
    { ...original, timezone: 'UTC' },
    { ...original, utc_offset_seconds: 0 },
    { ...original, daily: undefined },
    { ...original, daily_units: undefined },
    { ...original, daily_units: { ...daily_units, snowfall_sum: 'mm' } },
    { ...original, daily_units: { ...daily_units, time: 'unix' } },
    { ...original, daily: { ...daily, time: daily.time.with(1, daily.time[0]) } },
    { ...original, daily: { ...daily, time: daily.time.slice(1) } },
    { ...original, daily: { ...daily, snowfall_sum: [1, '0', null] } },
    { ...original, daily: { ...daily, snowfall_sum: [1, null] } },
    { ...original, daily: { ...daily, extra: daily.snowfall_sum } },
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
      UpstreamError,
    );
  }
});

test('upstream failure exposes only the HTTP status and a generic message', async () => {
  const input = single('ecmwf_ifs');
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
