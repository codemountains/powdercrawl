import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyInvalid, verifyMcp } from '../../scripts/release/verify-mcp.mjs';

test('the negative release case rejects a 500 and an unrelated MCP tool error', async () => {
  const context = {
    origin: 'https://test.invalid',
    evidence() {},
    check(label: string, expected: unknown, actual: unknown) {
      assert.deepEqual(actual, expected, label);
    },
    async request(url: string) {
      const { pathname } = new URL(url);
      if (pathname === '/en/forecast') return new Response('# Invalid forecast query', { status: 400 });
      const missing = pathname.endsWith('00000');
      return new Response(missing ? '# Page not found' : '# Invalid query', { status: missing ? 404 : 400 });
    },
    shared: {
      toolDefinitions: new Map(),
      mcpClient: {
        async callTool() {
          return { isError: true, content: [{ type: 'text', text: 'Too many requests' }] };
        },
      },
    },
  };

  await assert.rejects(
    verifyInvalid({ ...context, request: async () => new Response('# Page not found', { status: 500 }) }),
    /00000 status/,
  );
  await assert.rejects(verifyInvalid(context), /Station not found/);
});

test('a failed background MCP stream fails verification even when initialization and list succeed', async () => {
  const cleanup: Array<() => Promise<void>> = [];
  const context = {
    origin: 'https://test.invalid',
    onClose(fn: () => Promise<void>) {
      cleanup.push(fn);
    },
    check(label: string, expected: unknown, actual: unknown) {
      assert.deepEqual(actual, expected, label);
    },
    async request(_url: URL, init: RequestInit) {
      if (init.method === 'GET') return new Response(null, { status: 500 });
      const { id, method, params } = JSON.parse(String(init.body));
      if (method === 'notifications/initialized') return new Response(null, { status: 202 });
      const result =
        method === 'initialize'
          ? {
              protocolVersion: params.protocolVersion,
              serverInfo: { name: 'Powdercrawl', version: '1' },
              capabilities: { tools: {} },
            }
          : { tools: [] };
      return Response.json({ jsonrpc: '2.0', id, result });
    },
  };
  try {
    await assert.rejects(verifyMcp(context), /Optional MCP stream status/);
  } finally {
    for (const close of cleanup) await close();
  }
});
