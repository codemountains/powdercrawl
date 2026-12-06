import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';

// Workers' Cache API, reduced to what the Worker uses: keys are URLs and stored copies never expire here.
function edgeCache(t: test.TestContext) {
  const store = new Map<string, Response>();
  const cache = {
    async match(request: Request) {
      return store.get(request.url)?.clone();
    },
    async put(request: Request, response: Response) {
      store.set(request.url, response);
    },
  };
  Object.defineProperty(globalThis, 'caches', { value: { default: cache }, configurable: true });
  t.after(() => {
    delete (globalThis as { caches?: unknown }).caches;
  });
  return store;
}

function fixture(t: test.TestContext) {
  const store = edgeCache(t);
  let revision = 1;
  const revisionReads = mock.fn(async () => ({ results: [{ version: revision }], meta: { rows_read: 1 } }));
  const queries = mock.fn(async () => ({ results: [], meta: { rows_read: 0 } }));
  const db = {
    prepare: (sql: string) =>
      sql.includes('web_revision') ? { all: revisionReads } : { all: queries, bind: () => ({ all: queries }) },
  };
  const pending: Promise<unknown>[] = [];
  const points: AnalyticsEngineDataPoint[] = [];
  const env = {
    DB: db,
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint: (point: AnalyticsEngineDataPoint) => points.push(point) },
  } as unknown as Env;
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
  const fetch = async (request: Request) => {
    const response = await worker.fetch(request, env, ctx);
    await Promise.all(pending);
    return response;
  };
  return { store, fetch, queries, revisionReads, points, publish: () => revision++ };
}

function callTool(id: number, args: Record<string, unknown>) {
  return new Request('https://powder.example/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      'cf-connecting-ip': '192.0.2.1',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'find_nearby_stations', arguments: args },
    }),
  });
}

async function structured(response: Response) {
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

test('MCP tool results are served from the edge cache until the next publication', async (t) => {
  const { fetch, queries, revisionReads, points, publish } = fixture(t);
  const args = { latitude: 36.7, longitude: 137.85 };
  const first = await structured(await fetch(callTool(1, args)));
  assert.equal(queries.mock.callCount(), 1);

  // Explicit defaults validate to the same arguments.
  const second = await structured(await fetch(callTool(2, { ...args, limit: 20 })));
  assert.deepEqual(second, first);
  assert.equal(queries.mock.callCount(), 1);
  assert.equal(revisionReads.mock.callCount(), 2);

  await fetch(callTool(3, { ...args, limit: 5 }));
  assert.equal(queries.mock.callCount(), 2, 'other arguments are a separate entry');

  publish();
  await fetch(callTool(4, args));
  assert.equal(queries.mock.callCount(), 3, 'a publication starts a new generation');
  assert.deepEqual(
    points.map(({ blobs }) => blobs),
    [
      ['ok', 'miss'],
      ['ok', 'hit'],
      ['ok', 'miss'],
      ['ok', 'miss'],
    ],
  );
});

test('the sitemap is cached at the edge without reading D1 on a hit', async (t) => {
  const { fetch, queries, revisionReads, store } = fixture(t);
  const sitemap = () => fetch(new Request('https://powder.example/sitemap.xml'));
  const miss = await sitemap();
  assert.equal(miss.headers.get('x-powdercrawl-cache'), 'miss');
  assert.equal(miss.headers.get('cache-control'), 'public, max-age=3600');
  const body = await miss.text();
  const reads = queries.mock.callCount();
  assert.ok(reads > 0);
  assert.equal([...store.values()][0].headers.get('cache-control'), 'public, max-age=86400');

  const hit = await sitemap();
  assert.equal(hit.headers.get('x-powdercrawl-cache'), 'hit');
  assert.equal(hit.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(await hit.text(), body);
  assert.equal(queries.mock.callCount(), reads);
  assert.equal(revisionReads.mock.callCount(), 0);
});
