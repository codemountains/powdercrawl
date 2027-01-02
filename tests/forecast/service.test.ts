import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePlace } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { relayForecast } from '../../apps/heartbeat/src/forecast';
import type { Env } from '../../apps/worker/src/env';
import { comparisonForecasts } from '../../apps/worker/src/forecast/comparison';
import { type Model, parseInput, type Variable } from '../../apps/worker/src/forecast/provider';
import { getForecast } from '../../apps/worker/src/forecast/service';
import { requestRecord } from '../../apps/worker/src/observability';
import { forecastPage } from '../../apps/worker/src/web/pages/forecast';
import { fakeD1 } from '../support/database';
import { forecastFixture } from '../support/forecast';

const origin = 'https://powder.example';
const input = parseInput({ latitude: 36.70003, longitude: 137.83, elevation: 1800 });
const request = () => new Request('https://powder.example/mcp', { headers: { 'CF-Connecting-IP': '192.0.2.8' } });
const ctx = { waitUntil() {} };

function setup(t: test.TestContext) {
  const storage = new Map<string, string>();
  const logs = t.mock.method(console, 'log', () => {});
  const allow = t.mock.fn(async () => ({ success: true }));
  const reserve = t.mock.fn(async () => ({ meta: { changes: 1, rows_read: 1, rows_written: 1 } }));
  const forecast = t.mock.fn(relayForecast);
  const env = {
    FORECAST_ENABLED: 'true',
    FORECAST_CACHE: {
      async get(key: string | string[]) {
        const read = (k: string) => JSON.parse(storage.get(k) ?? 'null');
        return typeof key === 'string' ? read(key) : new Map(key.map((k) => [k, read(k)]));
      },
      async put(key: string, value: string) {
        storage.set(key, value);
      },
    },
    DB: fakeD1({
      prepare: () => ({
        all: async () => ({ results: [{ version: 1, cache_secret: 'test-secret' }], meta: { rows_read: 1 } }),
        bind: () => ({ run: reserve }),
      }),
    }),
    FORECAST_LIMIT: { limit: allow },
    HEARTBEAT: { forecast },
  } as unknown as Env;
  const events = () =>
    logs.mock.calls
      .map((call) => JSON.parse(String(call.arguments[0])))
      .filter((log) => log.operation === 'forecast.request');
  return { env, allow, reserve, forecast, logs, events };
}

test('reserve calls only on misses and record usage without request parameters', async (t) => {
  const { env, reserve, forecast, logs, allow, events } = setup(t);
  const upstream = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    const single = parseInput({ ...input, models: [url.searchParams.get('models')] });
    return Response.json(forecastFixture(single, Date.now()));
  });
  const first = await getForecast(env, input, request(), ctx);
  assert.deepEqual(await getForecast(env, input, request(), ctx), first);
  assert.equal(reserve.mock.callCount(), 1);
  assert.equal(upstream.mock.callCount(), 4);
  assert.equal(forecast.mock.callCount(), 4);
  assert.deepEqual(allow.mock.calls[0].arguments, [{ key: '192.0.2.8', delta: 4 }]);
  const output = logs.mock.calls.map((c) => String(c.arguments[0]));
  assert.doesNotMatch(output.join(' '), /36\.70003|137\.83|192\.0\.2/);
  assert.deepEqual(
    events().map((e) => [e.cache, e.outcome, e.reservedCalls]),
    [
      ['miss', 'ok', 4.4],
      ['hit', 'ok', 0],
    ],
  );
});

test('automatic crawlers cannot spend either forecast allowance on a web cache miss', async (t) => {
  const { env, allow, reserve, forecast, events } = setup(t);
  forecast.mock.mockImplementation(async () => ({ status: 502 }));
  const url = new URL('/forecast?place_id=ski-000360', origin);
  for (const agent of [
    'meta-externalagent/1.1',
    'Mozilla/5.0 (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))',
    'Meta-WebIndexer/1.1',
    'meta-externalads/1.1',
    'Googlebot/2.1',
    'GPTBot/1.2',
    'Claude-SearchBot/1.0',
    'PerplexityBot/1.0',
    'ExaSearchBot/1.0',
    'Baiduspider/2.0',
    'SomeNewBot/1.0',
  ]) {
    const req = new Request(url, { headers: { 'User-Agent': agent } });
    assert.equal((await forecastPage(env, req, url, 'ja', ctx)).status, 403, agent);
    const event = events().at(-1);
    assert.deepEqual([event.cache, event.outcome, event.reservedCalls], ['miss', 'crawler_blocked', 0]);
  }
  assert.equal(allow.mock.callCount(), 0);
  assert.equal(reserve.mock.callCount(), 0);
  assert.equal(forecast.mock.callCount(), 0);
});

test('web pages draw on the web share of the budget and MCP does not', async (t) => {
  const { env, reserve, events } = setup(t);
  const bound: unknown[][] = [];
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql: string) => {
    const statement = prepare(sql);
    return Object.assign(Object.create(statement), {
      all: () => statement.all(),
      bind: (...values: unknown[]) => {
        bound.push(values);
        return statement.bind(...values);
      },
    });
  };
  reserve.mock.mockImplementation(async () => ({ meta: { changes: 0, rows_read: 1, rows_written: 0 } }));
  const url = new URL('/forecast?place_id=ski-000360', origin);
  const page = await forecastPage(env, new Request(url), url, 'ja', ctx);
  assert.equal(page.status, 429);
  await assert.rejects(getForecast(env, input, request(), ctx), { status: 429 });
  assert.deepEqual(
    bound.map((values) => values[9]),
    [4.4, 0],
  );
  assert.deepEqual(
    events().map((e) => e.surface),
    ['web', 'mcp'],
  );
});

test('browsers and user-directed agents can still request new forecasts', async (t) => {
  const { env, forecast } = setup(t);
  const now = Date.parse('2026-12-22T19:00:00+09:00');
  t.mock.method(Date, 'now', () => now);
  forecast.mock.mockImplementation(async (single) => ({
    data: forecastFixture(single, now),
    source: 'https://open-meteo.com/',
    fetchedAt: jstTimestamp(now),
  }));
  const agents = [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
    'ChatGPT-User/1.0',
    'Claude-User/1.0',
    'Perplexity-User/1.0',
    'ExaUser/1.0 (+https://exauser.crawler.exa.ai)',
    'meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    'powdercrawl-release-probe/1.0',
  ];
  for (const [index, agent] of agents.entries()) {
    const url = new URL('/en/forecast.md?latitude=36&longitude=137&models=ecmwf_ifs&elevation=' + index, origin);
    const req = new Request(url, { headers: { 'User-Agent': agent } });
    const page = await forecastPage(env, req, url, 'en', ctx);
    assert.equal(page.status ?? 200, 200, agent);
  }
  assert.equal(forecast.mock.callCount(), agents.length);
});

test('a disabled service, per-client refusal or a spent global budget stops before upstream', async (t) => {
  const { env, allow, reserve, forecast, events } = setup(t);
  await assert.rejects(getForecast({ ...env, FORECAST_ENABLED: 'false' }, input, request(), ctx), { status: 503 });
  allow.mock.mockImplementationOnce(async () => ({ success: false }));
  await assert.rejects(getForecast(env, input, request(), ctx), { status: 429 });
  assert.equal(reserve.mock.callCount(), 0);
  reserve.mock.mockImplementationOnce(async () => ({ meta: { changes: 0, rows_read: 1, rows_written: 0 } }));
  await assert.rejects(getForecast(env, input, request(), ctx), { status: 429 });
  assert.equal(forecast.mock.callCount(), 0);
  assert.deepEqual(
    events().map((e) => [e.outcome, e.reservedCalls]),
    [
      ['client_limit', 0],
      ['budget_limit', 0],
    ],
  );
});

test('the private relay masks network errors, honors quota refusals and never caches failures', async (t) => {
  const { env, reserve, events } = setup(t);
  const single = parseInput({ ...input, models: ['ecmwf_ifs'] });
  const upstream = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('sensitive location');
  });
  await assert.rejects(getForecast(env, single, request(), ctx), {
    status: 502,
    message: 'Forecast unavailable. Try again later.',
  });
  upstream.mock.mockImplementationOnce(async () => new Response('', { status: 429 }));
  await assert.rejects(getForecast(env, single, request(), ctx), { status: 429 });
  assert.equal(reserve.mock.callCount(), 2);
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  await assert.rejects(getForecast(env, single, request(), ctx), { status: 504 });
  assert.deepEqual(
    events().map((e) => [e.outcome, e.reservedCalls]),
    [
      ['upstream_502', 1.1],
      ['upstream_429', 1.1],
      ['upstream_504', 1.1],
    ],
  );
});

test('an internal failure logs the failed step and error name without its message', async (t) => {
  const { env, allow, reserve, forecast, logs, events } = setup(t);
  const fail = async () => {
    throw new TypeError('sensitive 36.70003');
  };
  const unavailable = { status: 503, message: 'Forecast unavailable. Try again later.' };
  allow.mock.mockImplementationOnce(fail);
  await assert.rejects(getForecast(env, input, request(), ctx), unavailable);
  reserve.mock.mockImplementationOnce(fail);
  await assert.rejects(getForecast(env, input, request(), ctx), unavailable);
  forecast.mock.mockImplementation(fail);
  await assert.rejects(getForecast(env, input, request(), ctx), unavailable);
  const broken = { ...env, DB: fakeD1({ prepare: () => ({ all: fail }) }) } as unknown as Env;
  await assert.rejects(getForecast(broken, input, request(), ctx), unavailable);
  assert.deepEqual(
    events().map((e) => [e.outcome, e.stage, e.error, e.reservedCalls]),
    [
      ['error', 'client_limit', 'TypeError', 0],
      ['error', 'budget', 'TypeError', 0],
      ['error', 'upstream', 'TypeError', 4.4],
      ['error', 'cache', 'TypeError', 0],
    ],
  );
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map((c) => c.arguments)), /sensitive|36\.70003/);
});

const summit = resolvePlace('mountain-000465', 'ja');
const upper = resolvePlace('ski-000360', 'ja', 'upper');
const base = resolvePlace('ski-000360', 'ja', 'base');
const kagura = resolvePlace('ski-000008', 'ja');
const naeba = resolvePlace('ski-000299', 'ja');

test('comparison size and all locations are validated before the first forecast reservation', async (t) => {
  const { env, allow, forecast } = setup(t);
  const run = (places: (typeof summit)[], forecast_days: number) =>
    comparisonForecasts(env, places, { forecast_days }, request(), ctx, origin, 'ja');
  const places = [summit, upper, base, kagura, naeba];
  allow.mock.mockImplementation(async () => ({ success: false }));
  await assert.rejects(run(places, 3), /product must not exceed 120/);
  await assert.rejects(run([summit, { ...base, latitude: 123 }], 1), /latitude/);
  assert.equal(allow.mock.callCount(), 0);
  const rows = await run(places, 2);
  assert.equal(rows[0].status, 'rate_limited');
  assert.equal(allow.mock.callCount(), 1);
  assert.equal(forecast.mock.callCount(), 0);
});

test('cloud comparisons keep the 120 series-day limit and charge only for uncached models', async (t) => {
  const { env, allow, reserve, forecast, events } = setup(t);
  const now = Date.parse('2026-12-22T19:00:00+09:00');
  t.mock.method(Date, 'now', () => now);
  forecast.mock.mockImplementation(async (single) => ({
    data: forecastFixture(single, now),
    source: 'https://open-meteo.com/',
    fetchedAt: jstTimestamp(now),
  }));
  const basic: Variable[] = ['snowfall', 'temperature_2m', 'wind_speed_10m', 'cloud_cover', 'cloud_cover_low'];
  const detailed: Variable[] = [...basic, 'cloud_cover_mid', 'cloud_cover_high'];
  const compare = (count: number, hourly?: Variable[], forecast_days?: number) =>
    comparisonForecasts(
      env,
      [summit, upper, base, kagura, naeba].slice(0, count),
      { hourly, forecast_days },
      request(),
      ctx,
      origin,
      'ja',
    );

  await assert.rejects(compare(3, detailed, 2), /product must not exceed 120/);
  assert.equal(allow.mock.callCount(), 0);
  assert.equal(reserve.mock.callCount(), 0);
  assert.equal(forecast.mock.callCount(), 0);
  for (const [count, hourly, days] of [
    [5, undefined, undefined],
    [3, basic, 2],
    [2, detailed, 2],
    [2, basic, 3],
  ] as const) {
    const results = await compare(count, hourly, days);
    assert.deepEqual(
      results.map((r) => r.status),
      Array(count).fill('ok'),
    );
    assert.deepEqual(
      events()
        .slice(-count)
        .map((e) => e.reservedCalls),
      Array(count).fill(4),
    );
    assert.deepEqual(await compare(count, hourly?.toReversed(), days), results);
    assert.deepEqual(
      events()
        .slice(-count)
        .map((e) => e.reservedCalls),
      Array(count).fill(0),
    );
  }
  assert.equal(reserve.mock.callCount(), 12);
  assert.equal(forecast.mock.callCount(), 48);
});

test('comparisons reuse identical requests while keeping separate citations and model values', async (t) => {
  const { env, forecast, reserve } = setup(t);
  const now = Date.parse('2026-12-22T19:00:00+09:00');
  t.mock.method(Date, 'now', () => now);
  forecast.mock.mockImplementation(async (single) => ({
    data: forecastFixture(single, now),
    source: 'https://open-meteo.com/',
    fetchedAt: jstTimestamp(now),
  }));
  const colocated = { ...summit, id: 'mountain-000466' };
  const places = [summit, upper, base, colocated];
  const rows = await comparisonForecasts(env, places, {}, request(), ctx, origin, 'ja');
  assert.equal(forecast.mock.callCount(), 12);
  assert.equal(reserve.mock.callCount(), 3);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.status, 'ok');
    const params = new URL(row.url).searchParams;
    assert.equal(params.get('place_id'), places[i].id);
    assert.equal(params.get('point'), places[i].kind === 'mountain' ? null : places[i].point);
    assert.equal(row.request.elevation, places[i].elevation);
    assert.equal(row.request.forecast_days, 2);
    assert.deepEqual(row.request.models, ['jma_seamless', 'ecmwf_ifs', 'gfs_seamless', 'icon_seamless']);
    assert.deepEqual(row.request.hourly, ['snowfall', 'temperature_2m', 'wind_speed_10m']);
    assert.equal(row.data.daily.snowfall_sum_jma_seamless[0], -0.02);
    assert.equal(row.data.daily.snowfall_sum_ecmwf_ifs[0], 0);
    assert.equal(row.data.hourly.snowfall_ecmwf_ifs[1], null);
  }
  const again = await comparisonForecasts(env, places, {}, request(), ctx, origin, 'en');
  assert.equal(forecast.mock.callCount(), 12);
  assert.equal(reserve.mock.callCount(), 3);
  assert.equal(again[0].status, 'ok');
  assert.equal(new URL(again[0].url).pathname, '/en/forecast');
  const mixed = request();
  const models: Model[] = ['gfs_seamless', 'icon_seamless'];
  const selected = await comparisonForecasts(env, [kagura, upper], { models }, mixed, ctx, origin, 'ja');
  for (const row of selected) {
    assert.equal(row.status, 'ok');
    assert.deepEqual(row.request.models, models);
  }
  assert.equal(forecast.mock.callCount(), 14);
  assert.equal(requestRecord(mixed).cache, 'miss');
});

test('a place failure preserves other places, but any model reporting 429 stops new lookups', async (t) => {
  const { env, forecast, reserve } = setup(t);
  const now = Date.parse('2026-12-23T08:00:00+09:00');
  t.mock.method(Date, 'now', () => now);
  forecast.mock.mockImplementation(async (single) => {
    if (single.latitude === upper.latitude) return { status: 502 };
    if (single.latitude === kagura.latitude) return { status: single.models[0] === 'jma_seamless' ? 502 : 429 };
    return { data: forecastFixture(single, now), source: 'https://open-meteo.com/', fetchedAt: jstTimestamp(now) };
  });
  const places = [summit, upper, base, kagura, naeba];
  const rows = await comparisonForecasts(env, places, {}, request(), ctx, origin, 'ja');
  assert.deepEqual(
    rows.map((row) => row.status),
    ['ok', 'unavailable', 'ok', 'rate_limited', 'skipped'],
  );
  assert.equal(reserve.mock.callCount(), 4);
  assert.equal(forecast.mock.callCount(), 16);
});

test('comparison forecasts never put a different JST day at the same array index', async (t) => {
  const { env, forecast } = setup(t);
  let now = Date.parse('2026-12-22T23:59:59+09:00');
  t.mock.method(Date, 'now', () => now);
  forecast.mock.mockImplementation(async (single) => {
    if (single.latitude === upper.latitude) now += 1000;
    return { data: forecastFixture(single, now), source: 'https://open-meteo.com/', fetchedAt: jstTimestamp(now) };
  });
  const places = [summit, upper, base];
  const rows = await comparisonForecasts(env, places, { models: ['ecmwf_ifs'] }, request(), ctx, origin, 'ja');
  assert.deepEqual(
    rows.map((row) => row.status),
    ['ok', 'date_changed', 'date_changed'],
  );
  assert.equal(forecast.mock.callCount(), 2);
});
