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

  const post = (body: string, ip?: string, protocolHeaders?: Record<string, string>) => {
    const headers = new Headers({
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      ...protocolHeaders,
    });
    if (ip) headers.set('cf-connecting-ip', ip);
    return worker.fetch(
      new Request('https://powder.example/mcp', {
        method: 'POST',
        headers,
        body,
      }),
      env,
      ctx,
    );
  };
  const send = (message: unknown, ip?: string) => post(JSON.stringify(message), ip);
  return { keys, read, send, post, writeDataPoint };
}

async function successfulReply(response: Response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  const body = await response.json();
  assert.ok(body && typeof body === 'object' && !Array.isArray(body));
  return body;
}

test('a single MCP tool consumes one slot and the next HTTP request receives 429 before D1', async () => {
  const { send, keys, read, writeDataPoint } = fixture(1);
  const ip = '192.0.2.1';
  const reply = await successfulReply(await send(nearby(1), ip));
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

test('legacy and modern MCP reject a whole batch before dispatch', async () => {
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const version = '2026-07-28';
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const call = nearby(2);
  for (const { headers, messages } of [
    { headers: undefined, messages: [list, call] },
    {
      headers: { 'mcp-protocol-version': version, 'mcp-method': 'tools/list' },
      messages: [
        { ...list, params: { _meta } },
        { ...call, params: { ...call.params, _meta } },
      ],
    },
  ]) {
    for (const batch of [[], messages.slice(0, 1), messages]) {
      const { post, keys, read, writeDataPoint } = fixture(1);
      const response = await post(JSON.stringify(batch), '192.0.2.1', headers);
      assert.equal(response.status, 400);
      const error = await response.json();
      assert.equal(error.jsonrpc, '2.0');
      assert.equal(error.error.code, -32600);
      assert.deepEqual(keys, ['192.0.2.1']);
      assert.equal(read.mock.callCount(), 0);
      assert.equal(writeDataPoint.mock.callCount(), 0);
    }
  }
});

test('MCP rejects malformed JSON and oversized bodies before dispatch', async () => {
  const { post, keys, read, writeDataPoint } = fixture(2);
  const invalid = await post('{', '192.0.2.1');
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, -32700);

  const limitBytes = 4 * 1024 * 1024;
  const message = JSON.stringify(nearby(1));
  const oversized = await post(message.padEnd(limitBytes + 1), '192.0.2.1');
  assert.equal(oversized.status, 413);
  assert.deepEqual(keys, ['192.0.2.1', '192.0.2.1']);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(writeDataPoint.mock.callCount(), 0);
});

test('tool exceptions count as errors and a failed metrics write preserves the tool response', async () => {
  const { send, read, writeDataPoint } = fixture(3);
  read.mock.mockImplementationOnce(async () => {
    throw new Error('Query unavailable');
  });
  const failed = await successfulReply(await send(nearby(1)));
  assert.equal(failed.result.isError, true);
  assert.deepEqual(writeDataPoint.mock.calls[0].arguments[0].blobs, ['error', 'bypass']);

  writeDataPoint.mock.mockImplementationOnce(() => {
    throw new Error('Telemetry unavailable');
  });
  const ok = await successfulReply(await send(nearby(2)));
  assert.equal(ok.result.structuredContent.total, 0);
});

test('requests without a client IP share a budget, including MCP discovery', async () => {
  const { send, keys, read } = fixture(1);
  const list = await successfulReply(await send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.ok(list.result.tools.some((tool: { name: string }) => tool.name === 'find_nearby_stations'));
  assert.equal(read.mock.callCount(), 0);
  assert.equal((await send(nearby(2))).status, 429);
  assert.equal(read.mock.callCount(), 0);
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1]);

  const reply = await successfulReply(await send(nearby(3), '192.0.2.2'));
  assert.equal(reply.result.structuredContent.total, 0);
  assert.notEqual(keys[2], keys[0]);
});
