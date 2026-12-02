import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';

const env = {
  DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [], meta: { rows_read: 0 } }) }) }) },
  REQUEST_LIMIT: { limit: async () => ({ success: true }) },
} as unknown as Env;
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const browserOrigin = 'https://client.example';

function send(init: RequestInit) {
  return worker.fetch(new Request('https://powder.example/mcp', init), env, ctx);
}

test('a browser client on another origin can call MCP', async () => {
  const response = await send({
    method: 'POST',
    headers: {
      origin: browserOrigin, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const data = (await response.text()).split(/\r?\n/).find(line => line.startsWith('data: '));
  assert.deepEqual(JSON.parse(data!.slice(6)), { result: {}, jsonrpc: '2.0', id: 1 });
});

test('a CORS preflight from another origin succeeds', async () => {
  const response = await send({
    method: 'OPTIONS',
    headers: { origin: browserOrigin, 'access-control-request-method': 'POST' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.match(response.headers.get('access-control-allow-headers') ?? '', /MCP-Protocol-Version/i);
});
