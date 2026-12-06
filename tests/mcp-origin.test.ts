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
      origin: browserOrigin,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  assert.deepEqual(await response.json(), { result: {}, jsonrpc: '2.0', id: 1 });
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

test('modern discovery uses the current protocol on the same endpoint', async () => {
  const version = '2026-07-28';
  const response = await send({
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': version,
      'mcp-method': 'server/discover',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  assert.equal(response.status, 200);
  assert.ok((await response.json()).result.supportedVersions.includes(version));
});

test('legacy initialization returns JSON and accepts the initialized notification with an empty 202', async () => {
  const version = '2025-11-25';
  const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
  const init = await send({
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    }),
  });
  assert.equal(init.status, 200);
  assert.match(init.headers.get('content-type') ?? '', /application\/json/);
  assert.equal((await init.json()).result.protocolVersion, version);
  const notification = await send({
    method: 'POST',
    headers: { ...headers, 'mcp-protocol-version': version },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), '');
});
