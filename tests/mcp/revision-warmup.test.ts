import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { fakeD1 } from '../support/database';

// The MCP app loads on the first /mcp request of the process, which is the tools/list request here.
test('a request that loads the MCP app without calling a tool warms the revision for the next tool call', async (t) => {
  const store = new Map<string, Response>();
  const cache = {
    match: async (request: Request) => store.get(request.url)?.clone(),
    put: async (request: Request, response: Response) => void store.set(request.url, response),
  };
  Object.defineProperty(globalThis, 'caches', { value: { default: cache }, configurable: true });
  t.after(() => {
    delete (globalThis as { caches?: unknown }).caches;
  });
  // Like D1 from a distant location, the read is still pending when the tool call needs it.
  const revisionReads = mock.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { results: [{ version: 1, upper_air_version: 1, cache_secret: 'test-secret' }], meta: { rows_read: 1 } };
  });
  const queries = mock.fn(async () => ({ results: [], meta: { rows_read: 0 } }));
  const env = {
    DB: fakeD1({
      prepare: (sql: string) =>
        sql.includes('web_revision') ? { all: revisionReads } : { all: queries, bind: () => ({ all: queries }) },
    }),
    WORKER_VERSION: { id: 'build' },
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint() {} },
  } as unknown as Env;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {}, props: {} };
  const post = (id: number, method: string, params?: object) =>
    worker.fetch(
      new Request('https://powder.example/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          'cf-connecting-ip': '192.0.2.1',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      }),
      env,
      ctx as unknown as ExecutionContext,
    );
  assert.equal((await post(1, 'tools/list')).status, 200);
  await Promise.all(pending);
  assert.equal(revisionReads.mock.callCount(), 1);
  const call = await post(2, 'tools/call', {
    name: 'find_nearby_stations',
    arguments: { latitude: 36.7, longitude: 137.85 },
  });
  await Promise.all(pending);
  assert.equal((await call.json()).result.isError, undefined);
  assert.equal(revisionReads.mock.callCount(), 1, 'the tool call reuses the revision the first request read');
});
