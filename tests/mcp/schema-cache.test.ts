import assert from 'node:assert/strict';
import test from 'node:test';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { cameraResult, cameraSelection, liveCamerasTool } from '../../apps/worker/src/mcp/live-cameras';
import { cacheJsonSchema } from '../../apps/worker/src/mcp/schema-cache';
import { snowCoverSelection, snowCoverTool } from '../../apps/worker/src/mcp/snow-cover';
import { type RegisterTool, registerTools, toolUpdate } from '../../apps/worker/src/mcp/tools';
import { snowCoverSchema } from '../../apps/worker/src/viirs/service';
import { fakeD1 } from '../support/database';

const target = 'draft-2020-12';
const modernVersion = '2026-07-28';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

function fixture() {
  const points: AnalyticsEngineDataPoint[] = [];
  const env = {
    DB: fakeD1({ prepare: () => ({ bind: () => ({ all: async () => ({ results: [], meta: { rows_read: 0 } }) }) }) }),
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint: (point: AnalyticsEngineDataPoint) => points.push(point) },
  } as unknown as Env;
  return { env, points };
}

async function rpc(
  env: Env,
  version: string,
  method: string,
  params: Record<string, unknown> = {},
  host = 'powder.example',
) {
  const modern = version === modernVersion;
  const meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const name = typeof params.name === 'string' ? params.name : undefined;
  const response = await worker.fetch(
    new Request(`https://${host}/mcp`, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': version,
        ...(modern && { 'mcp-method': method, ...(name && { 'mcp-name': name }) }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: modern ? { ...params, _meta: meta } : params }),
    }),
    env,
    ctx,
  );
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

test('a cached schema keeps the original validation and converts once per direction and target', async () => {
  const schema = z.object({
    limit: z.int().min(1).default(20),
    lang: z.enum(['ja', 'en']).optional(),
    note: z.string().nullable(),
  });
  const original = schema['~standard'];
  const cached = cacheJsonSchema(schema)['~standard'];
  assert.equal(cached.validate, original.validate);
  assert.deepEqual(await cached.validate({ note: null }), { value: { limit: 20, note: null } });
  for (const io of ['input', 'output'] as const) {
    for (const draft of ['draft-2020-12', 'draft-07']) {
      const json = cached.jsonSchema[io]({ target: draft });
      assert.deepEqual(json, original.jsonSchema[io]({ target: draft }));
      assert.equal(cached.jsonSchema[io]({ target: draft }), json);
    }
  }
  assert.notDeepEqual(cached.jsonSchema.input({ target }), cached.jsonSchema.output({ target }));
  const options = { target, libraryOptions: { unrepresentable: 'any' } };
  const converted = cached.jsonSchema.input(options);
  assert.deepEqual(converted, original.jsonSchema.input(options));
  assert.notEqual(cached.jsonSchema.input(options), converted);
});

test('tools/list advertises unchanged tool schemas on every protocol, request after request', async () => {
  const expected = new Map<string, { inputSchema: unknown; outputSchema: unknown }>();
  registerTools(((name, { inputSchema, outputSchema }) => {
    expected.set(name, {
      inputSchema: inputSchema['~standard'].jsonSchema.input({ target }),
      outputSchema: outputSchema['~standard'].jsonSchema.output({ target }),
    });
  }) as RegisterTool);
  expected.set(liveCamerasTool, {
    inputSchema: cameraSelection['~standard'].jsonSchema.input({ target }),
    outputSchema: cameraResult['~standard'].jsonSchema.output({ target }),
  });
  expected.set(snowCoverTool, {
    inputSchema: snowCoverSelection['~standard'].jsonSchema.input({ target }),
    outputSchema: snowCoverSchema['~standard'].jsonSchema.output({ target }),
  });
  const { env } = fixture();
  const call = { name: 'get_latest_observations', arguments: { station_id: 'x' } };
  for (let round = 0; round < 3; round++) {
    await Promise.all(
      [modernVersion, ...SUPPORTED_PROTOCOL_VERSIONS].map(async (version) => {
        const [{ tools }, failed] = await Promise.all([
          rpc(env, version, 'tools/list'),
          rpc(env, version, 'tools/call', call),
        ]);
        assert.equal(failed.isError, true);
        assert.match(failed.content[0].text, /Input validation error/);
        const advertised = tools.map(({ name, inputSchema, outputSchema }: Record<string, unknown>) => [
          name,
          { inputSchema, outputSchema },
        ]);
        assert.deepEqual(new Map(advertised), expected);
      }),
    );
  }
});

test('cached capability notices only announce enabled tools that the model can call', async () => {
  for (const forecast of [true, false]) {
    for (const app of [true, false]) {
      const { env } = fixture();
      env.FORECAST_ENABLED = String(forecast);
      env.AVALANCHE_WEB_ENABLED = 'true';
      env.AVALANCHE_APP_ENABLED = String(app);
      const result = await rpc(env, modernVersion, 'tools/call', { name: 'list_regions', arguments: {} });
      assert.equal(result.content.length, 2);
      assert.doesNotMatch(result.content[1].text, /THE DAY/);
      const notice = JSON.parse(result.content[1].text);
      assert.equal(notice.toolsRevision, toolUpdate.toolsRevision);
      assert.ok(notice.addedTools.includes(snowCoverTool));
      assert.ok(notice.addedTools.includes(liveCamerasTool));
      assert.equal(notice.addedTools.includes('show_avalanche_danger'), app);
      assert.ok(!notice.addedTools.includes('refresh_avalanche_danger'));
      assert.equal(notice.addedTools.includes('get_weather_forecast'), forecast);
      assert.equal(notice.addedTools.includes('compare_places'), forecast);
      assert.equal(notice.addedTools.includes('show_weather_map'), forecast);
      assert.equal(Object.hasOwn(notice.addedInputs, 'get_weather_forecast'), forecast);
      assert.equal(Object.hasOwn(notice.addedOutputs, 'get_weather_forecast'), forecast);
      assert.deepEqual(notice.defaultForecastModels, forecast ? toolUpdate.defaultForecastModels : undefined);
      assert.equal(Object.hasOwn(notice, 'addedForecastHourly'), forecast);
      assert.deepEqual(notice.addedInputs.get_observation_history, toolUpdate.addedInputs.get_observation_history);
    }
  }
});

test('get_live_cameras works without provider or database access and returns citations in both MCP formats', async (t) => {
  const { env, points } = fixture();
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected external request');
  });
  const call = (args: Record<string, unknown>) =>
    rpc(env, modernVersion, 'tools/call', { name: liveCamerasTool, arguments: args });
  const byName = await call({ query: ' ルスツリゾート ' });
  assert.ok(!byName.isError);
  const result = cameraResult.parse(byName.structuredContent);
  assert.deepEqual(JSON.parse(byName.content[0].text), result);
  assert.equal(result.status, 'cameras');
  assert.equal(result.place?.id, 'ski-000006');
  const view = result.cameras.find((c) => c.gauges.length)!;
  assert.equal(view.pages[0].url, 'https://rusutsu.com/live-mountain-cams/');
  assert.equal(view.feeds[0].url, view.gauges[0].feedUrl);
  assert.equal(view.feeds[0].format, 'jpeg');
  assert.equal(view.gauges[0].kind, 'new_snow');
  assert.match(view.gauges[0].resetJst!, /16時/);
  assert.match(view.gauges[0].instructions, /リセット/);
  const byId = await call({ place_id: result.place!.id });
  assert.deepEqual(byId.structuredContent.cameras, result.cameras);
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(
    points.map((point) => point.indexes),
    [[liveCamerasTool], [liveCamerasTool]],
  );
  for (const args of [
    {},
    { query: '　' },
    { query: '山', place_id: 'ski-000001' },
    { place_id: 'mountain-000001' },
    { place_id: 'ski-000001', offset: 1 },
    { query: '山', offset: -1 },
    { url: 'https://example.org' },
  ]) {
    assert.equal((await call(args)).isError, true, JSON.stringify(args));
  }
});

test('get_nearby_snow validates a name or place ID and preserves search settings across selection', async () => {
  const { env } = fixture();
  const name = 'get_nearby_snow';
  const { tools } = await rpc(env, modernVersion, 'tools/list');
  const tool = tools.find((tool: { name: string }) => tool.name === name);
  assert.ok(tool.annotations.readOnlyHint);
  const inputs = tool.inputSchema.properties;
  assert.deepEqual(Object.keys(inputs).sort(), [
    'lang',
    'limit',
    'offset',
    'period_hours',
    'place_id',
    'point',
    'query',
    'radius_km',
  ]);
  assert.deepEqual([inputs.period_hours.default, inputs.radius_km.default, inputs.limit.default], [24, 50, 5]);
  assert.deepEqual(inputs.point.enum, ['upper', 'base']);
  assert.deepEqual(tool.outputSchema.properties.status.enum, [
    'not_found',
    'candidates',
    'no_stations',
    'observations',
  ]);

  const call = (args: Record<string, unknown>) => rpc(env, modernVersion, 'tools/call', { name, arguments: args });
  const query = '赤倉温泉スキー場';
  const settings = { point: 'base', period_hours: 6, radius_km: 30, limit: 1, lang: 'en' };
  const reply = await call({ query, ...settings });
  assert.ok(JSON.parse(reply.content[1].text).addedTools.includes(name));
  const choices = reply.structuredContent;
  assert.equal(choices.status, 'candidates');
  assert.equal(choices.candidates.length, 2, 'the station limit does not trim destination candidates');
  const place = choices.candidates[0];
  assert.equal(place.point, 'base');
  const { structuredContent: result } = await call({ place_id: place.id, ...settings });
  assert.equal(result.status, 'no_stations', 'this fixture has no stations');
  assert.equal(result.url, place.url);
  assert.deepEqual(
    [result.place.id, result.place.point, result.hours, result.radiusKm, result.limit],
    [place.id, 'base', 6, 30, 1],
  );
  assert.ok(result.suggestedRadiusKm > result.radiusKm);
  assert.deepEqual(result.rows, []);
  for (const args of [
    {},
    { query, place_id: place.id },
    { query: '　' },
    { query: '山'.repeat(101) },
    { place_id: '48141' },
    { query, point: 'summit' },
    { query, period_hours: 1 },
    { query, radius_km: 201 },
    { query, limit: 0 },
    { query, offset: -1 },
  ]) {
    const invalid = await call(args);
    assert.equal(invalid.isError, true, JSON.stringify(args));
    assert.match(invalid.content[0].text, /Input validation error/);
  }
});

test('output schemas advertise every returned time as JST with its offset', () => {
  const times: string[] = [];
  const visit = (node: unknown, path: string) => {
    if (!node || typeof node !== 'object') return;
    const schema = node as Record<string, unknown>;
    if (schema.format === 'date-time') {
      times.push(path);
      const pattern = new RegExp(String(schema.pattern));
      assert.ok(pattern.test('2026-12-18T21:00:00+09:00') && !pattern.test('2026-12-18T12:00:00Z'), path);
    }
    for (const [key, value] of Object.entries(schema)) visit(value, path + '/' + key);
  };
  registerTools(((name, { outputSchema }) =>
    visit(outputSchema['~standard'].jsonSchema.output({ target }), name)) as RegisterTool);
  for (const path of ['get_snowfall_totals/properties/start', 'get_statistics/properties/start']) {
    assert.ok(times.includes(path), path);
  }
});

test('concurrent tool calls keep their own origin and bindings', async () => {
  const servers = [
    { host: 'a.example', ...fixture() },
    { host: 'b.example', ...fixture() },
  ];
  const calls = Array.from({ length: 12 }, (_, i) => {
    const { host, env } = servers[i % 2];
    const version = i % 3 ? '2025-06-18' : modernVersion;
    const args = { name: 'find_nearby_stations', arguments: { latitude: 36, longitude: 137 } };
    return rpc(env, version, 'tools/call', args, host).then((result) => ({ host, result }));
  });
  for (const { host, result } of await Promise.all(calls)) {
    assert.equal(new URL(result.structuredContent.url).host, host);
  }
  for (const { points } of servers) assert.equal(points.length, 6);
});
