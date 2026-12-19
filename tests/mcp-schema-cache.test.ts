import assert from 'node:assert/strict';
import test from 'node:test';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';
import { cacheJsonSchema } from '../apps/worker/src/mcp/server';
import { type RegisterTool, registerTools } from '../apps/worker/src/mcp/tools';

const target = 'draft-2020-12';
const modernVersion = '2026-07-28';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

function fixture() {
  const points: AnalyticsEngineDataPoint[] = [];
  const env = {
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [], meta: { rows_read: 0 } }) }) }) },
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
  // The default makes limit optional as input but always present as output.
  assert.notDeepEqual(cached.jsonSchema.input({ target }), cached.jsonSchema.output({ target }));
  const options = { target, libraryOptions: { unrepresentable: 'any' } };
  const converted = cached.jsonSchema.input(options);
  assert.deepEqual(converted, original.jsonSchema.input(options));
  assert.notEqual(cached.jsonSchema.input(options), converted);
});

test('tools/list advertises unchanged tool schemas on every protocol, request after request', async () => {
  // Called directly, registerTools passes the Zod schemas themselves, so these are fresh conversions.
  // The server's cached conversions must keep matching them after the SDK has used them.
  const expected = new Map<string, { inputSchema: unknown; outputSchema: unknown }>();
  registerTools(((name, { inputSchema, outputSchema }) => {
    expected.set(name, {
      inputSchema: inputSchema['~standard'].jsonSchema.input({ target }),
      outputSchema: outputSchema['~standard'].jsonSchema.output({ target }),
    });
  }) as RegisterTool);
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
