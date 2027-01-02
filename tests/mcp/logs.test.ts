import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import { fetchForecast, type ModelInput } from '../../apps/worker/src/forecast/provider';
import worker from '../../apps/worker/src/index';
import { database } from '../support/database';
import { forecastFixture } from '../support/forecast';

// The privacy policy states that MCP request bodies, including tool inputs and the metadata
// that clients such as ChatGPT attach, are not recorded in execution logs.
test('MCP tool calls keep tool inputs and client metadata out of logs and usage metrics', async (t) => {
  const db = await database(t);
  const lines: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => {
      lines.push(
        args
          .map((arg) =>
            arg instanceof Error ? (arg.stack ?? String(arg)) : typeof arg === 'string' ? arg : JSON.stringify(arg),
          )
          .join(' '),
      );
    });
  }
  const forecasts: ModelInput[] = [];
  const points: AnalyticsEngineDataPoint[] = [];
  const env = {
    DB: db,
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
    FORECAST_ENABLED: 'true',
    FORECAST_BUDGET: 'staging',
    FORECAST_LIMIT: { limit: async () => ({ success: true }) },
    FORECAST_CACHE: {
      get: async (key: string | string[]) => (typeof key === 'string' ? null : new Map()),
      put: async () => {},
    },
    HEARTBEAT: {
      forecast: async (input: ModelInput) => {
        forecasts.push(input);
        if (forecasts.length > 1) throw new Error('failed at 36.123457');
        const now = Date.now();
        return fetchForecast(input, async () => Response.json(forecastFixture(input, now)), now);
      },
    },
    MCP_USAGE: { writeDataPoint: (point: AnalyticsEngineDataPoint) => points.push(point) },
  } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  let id = 0;
  const call = async (method: string, params: unknown) =>
    (
      await worker.fetch(
        new Request('https://powder.example/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': '2025-06-18',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        }),
        env,
        ctx,
      )
    ).text();

  await call('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  const _meta = {
    'openai/userLocation': { city: 'ZZCITY' },
    'openai/subject': 'ZZSUBJECT',
    'openai/session': 'ZZSESSION',
  };
  const calls: Array<[string, Record<string, unknown>]> = [
    ['find_nearby_stations', { latitude: 36.123457, longitude: 137.654321 }],
    ['search_stations', { query: 'ZZQUERY' }],
    ['get_nearby_snow', { query: 'ZZDESTINATION' }],
    ['get_live_cameras', { query: 'ZZCAMERA' }],
    ['show_snow_cover', { latitude: 36.123457, longitude: 137.654321 }],
    ['get_rankings', { region: 'ZZREGION' }],
    ['get_latest_observations', { station_id: '00000' }],
    ['get_latest_observations', { station_id: 'ZZBADID' }],
    ['get_weather_forecast', { latitude: 36.123457, longitude: 137.654321, models: ['ecmwf_ifs'] }],
    ['get_weather_forecast', { latitude: 36.123457, longitude: 137.654321, models: ['ecmwf_ifs'] }],
    ['ZZTOOL', { query: 'ZZQUERY' }],
  ];
  for (const [name, args] of calls) await call('tools/call', { name, arguments: args, _meta });

  assert.ok(
    lines.some((line) => line.includes('"operation":"query.nearby"')),
    'the tool calls reach the logged queries',
  );
  assert.equal(forecasts[0].latitude, 36.123457);
  assert.equal(forecasts.length, 2);
  assert.deepEqual(
    lines.filter((line) => /36\.123457|137\.654321|ZZ[A-Z]+/.test(line)),
    [],
  );
  const summaries = lines
    .map((line) => JSON.parse(line))
    .filter((line) => line.operation === 'request')
    .map(({ surface, route, status, rpc, tool, cache }) => ({ surface, route, status, rpc, tool, cache }));
  const reached = (name: string, args: Record<string, unknown>) => name !== 'ZZTOOL' && args.station_id !== 'ZZBADID';
  assert.deepEqual(summaries, [
    { surface: 'mcp', route: '/mcp', status: 200, rpc: 'initialize', tool: undefined, cache: undefined },
    ...calls.map(([name, args]) => ({
      surface: 'mcp',
      route: '/mcp',
      status: 200,
      rpc: 'tools/call',
      tool: name === 'ZZTOOL' ? 'unknown' : name,
      cache: name === 'get_weather_forecast' ? 'miss' : reached(name, args) ? 'bypass' : undefined,
    })),
  ]);
  assert.deepEqual(
    points.map(({ indexes, blobs }) => [indexes, blobs]),
    [
      [['find_nearby_stations'], ['ok', 'bypass']],
      [['search_stations'], ['ok', 'bypass']],
      [['get_nearby_snow'], ['ok', 'bypass']],
      [['get_live_cameras'], ['ok', 'bypass']],
      [['show_snow_cover'], ['error', 'bypass']],
      [['get_rankings'], ['error', 'bypass']],
      [['get_latest_observations'], ['error', 'bypass']],
      [['get_weather_forecast'], ['ok', 'miss']],
      [['get_weather_forecast'], ['error', 'miss']],
    ],
  );
  for (const point of points) {
    assert.deepEqual(Object.keys(point).sort(), ['blobs', 'doubles', 'indexes']);
    assert.equal(point.doubles?.length, 1);
    assert.ok(Number.isFinite(point.doubles[0]) && point.doubles[0] >= 0);
  }
});
