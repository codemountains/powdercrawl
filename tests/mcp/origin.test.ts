import assert from 'node:assert/strict';
import test from 'node:test';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { fakeD1 } from '../support/database';

const env = {
  DB: fakeD1({ prepare: () => ({ bind: () => ({ all: async () => ({ results: [], meta: { rows_read: 0 } }) }) }) }),
  REQUEST_LIMIT: { limit: async () => ({ success: true }) },
  READ_LIMIT: { limit: async () => ({ success: true }) },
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
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.match(response.headers.get('access-control-allow-headers') ?? '', /MCP-Protocol-Version/i);
});

test('a workers.dev endpoint rejects requests for another Host', async () => {
  const request = (host: string) =>
    worker.fetch(
      new Request('https://powder.example.workers.dev/mcp', {
        method: 'POST',
        headers: { host, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      env,
      ctx,
    );
  assert.equal((await request('powder.example.workers.dev')).status, 200);
  const rejected = await request('rebound.example');
  assert.equal(rejected.status, 403);
  assert.equal((await rejected.json()).error.code, -32000);
});

test('a stateless endpoint answers a stream request with 405 that a browser can read', async () => {
  const response = await send({ method: 'GET', headers: { origin: browserOrigin, accept: 'text/event-stream' } });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal((await response.json()).jsonrpc, '2.0');
});

const modernVersion = '2026-07-28';

async function modernRequest(method: string, params: { name?: string; arguments?: Record<string, unknown> } = {}) {
  const response = await send({
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': modernVersion,
      'mcp-method': method,
      ...(params.name && { 'mcp-name': params.name }),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': modernVersion,
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(reply.id, 1);
  return reply.result;
}

test('modern discovery uses the current protocol on the same endpoint', async () => {
  const result = await modernRequest('server/discover');
  assert.ok(result.supportedVersions.includes(modernVersion));
});

test('the Server Card repeats what the server reports to modern and legacy clients', async () => {
  const card = await (await worker.fetch(new Request('https://powder.example/mcp/server-card'), env, ctx)).json();
  const discovered = await modernRequest('server/discover');
  assert.deepEqual(discovered._meta['io.modelcontextprotocol/serverInfo'], card.serverInfo);
  assert.deepEqual(discovered.capabilities, card.capabilities);
  assert.deepEqual(card.remotes[0].supportedProtocolVersions, [
    ...discovered.supportedVersions,
    ...SUPPORTED_PROTOCOL_VERSIONS,
  ]);
  for (const protocolVersion of SUPPORTED_PROTOCOL_VERSIONS) {
    const response = await send({
      method: 'POST',
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      }),
    });
    const { result } = await response.json();
    assert.equal(result.protocolVersion, protocolVersion);
    assert.deepEqual(result.serverInfo, card.serverInfo);
    assert.deepEqual(result.capabilities, card.capabilities);
  }
});

test('a modern client can list and call a tool in separate requests', async () => {
  const name = 'find_nearby_stations';
  const { tools } = await modernRequest('tools/list');
  assert.ok(tools.some((tool: { name: string }) => tool.name === name));
  const result = await modernRequest('tools/call', { name, arguments: { latitude: 36, longitude: 137 } });
  assert.equal(result.structuredContent.total, 0);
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
