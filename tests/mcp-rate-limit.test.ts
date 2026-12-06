import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';

function nearby(id: number) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'find_nearby_stations', arguments: { latitude: 36, longitude: 137 } },
  };
}

function fixture(capacity: number) {
  const keys: string[] = [];
  const used = new Map<string, number>();
  const limit = async ({ key }: { key: string }) => {
    keys.push(key);
    const count = used.get(key) ?? 0;
    if (count >= capacity) return { success: false };
    used.set(key, count + 1);
    return { success: true };
  };
  const read = mock.fn(async () => ({ results: [], meta: { rows_read: 0 } }));
  const db = { prepare: () => ({ bind: () => ({ all: read }) }) };
  const writeDataPoint = mock.fn((_point: AnalyticsEngineDataPoint) => {});
  const env = { DB: db, REQUEST_LIMIT: { limit }, MCP_USAGE: { writeDataPoint } } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

  const send = (body: unknown, ip?: string) => {
    const headers = new Headers({
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    });
    if (ip) headers.set('cf-connecting-ip', ip);
    return worker.fetch(
      new Request('https://powder.example/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
      env,
      ctx,
    );
  };
  return { keys, read, send, writeDataPoint };
}

async function replies(response: Response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  const body = await response.json();
  return Array.isArray(body) ? body : [body];
}

test('a single MCP tool consumes one slot and the next HTTP request receives 429 before D1', async () => {
  const { send, keys, read, writeDataPoint } = fixture(1);
  const ip = '192.0.2.1';
  const [reply] = await replies(await send(nearby(1), ip));
  assert.equal(reply.result.structuredContent.total, 0);
  assert.equal(keys.length, 1);
  assert.equal(read.mock.callCount(), 1);

  const denied = await send(nearby(2), ip);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('retry-after'), '60');
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  assert.equal(read.mock.callCount(), 1);
  assert.equal(writeDataPoint.mock.callCount(), 1);
});

test('a legacy batch returns a result for each call and only admitted tools read D1', async () => {
  const { send, keys, read, writeDataPoint } = fixture(2);
  const messages = await replies(await send([nearby(1), nearby(2), nearby(3)], '192.0.2.1'));
  assert.deepEqual(messages.map((message) => message.id).sort(), [1, 2, 3]);
  const accepted = messages.filter((message) => !message.result.isError);
  const rejected = messages.filter((message) => message.result.isError);
  assert.deepEqual(
    accepted.map((message) => message.result.structuredContent.total),
    [0, 0],
  );
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].result.content[0].text, /60/);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1);
  const outcomes = writeDataPoint.mock.calls.map((call) => call.arguments[0].blobs?.[0]);
  assert.deepEqual(outcomes.sort(), ['ok', 'ok', 'rate_limited']);
});

test('tool exceptions count as errors and a failed metrics write preserves the tool response', async () => {
  const { send, read, writeDataPoint } = fixture(3);
  read.mock.mockImplementationOnce(async () => {
    throw new Error('Query unavailable');
  });
  const [failed] = await replies(await send(nearby(1)));
  assert.equal(failed.result.isError, true);
  assert.deepEqual(writeDataPoint.mock.calls[0].arguments[0].blobs, ['error', 'bypass']);

  writeDataPoint.mock.mockImplementationOnce(() => {
    throw new Error('Telemetry unavailable');
  });
  const [ok] = await replies(await send(nearby(2)));
  assert.equal(ok.result.structuredContent.total, 0);
});

test('requests without a client IP share a budget, including MCP discovery', async () => {
  const { send, keys, read } = fixture(1);
  const [list] = await replies(await send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.ok(list.result.tools.some((tool: { name: string }) => tool.name === 'find_nearby_stations'));
  assert.equal(read.mock.callCount(), 0);
  assert.equal((await send(nearby(2))).status, 429);
  assert.equal(read.mock.callCount(), 0);
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1]);

  const [reply] = await replies(await send(nearby(3), '192.0.2.2'));
  assert.equal(reply.result.structuredContent.total, 0);
  assert.notEqual(keys[2], keys[0]);
});
