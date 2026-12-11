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
  const revisionReads = mock.fn(async () => ({
    results: [{ version: revision, cache_secret: 'test-secret' }],
    meta: { rows_read: 1 },
  }));
  const queries = mock.fn(async () => ({ results: [], meta: { rows_read: 0 } }));
  const db = {
    prepare: (sql: string) =>
      sql.includes('web_revision') ? { all: revisionReads } : { all: queries, bind: () => ({ all: queries }) },
  };
  const pending: Promise<unknown>[] = [];
  const points: AnalyticsEngineDataPoint[] = [];
  const version = { id: 'first-build' };
  const env = {
    DB: db,
    WORKER_VERSION: version,
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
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
  return { store, fetch, queries, revisionReads, points, version, publish: () => revision++ };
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
  const { fetch, queries, revisionReads, points, publish, store } = fixture(t);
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
  // Traces record cache key URLs, so the keys hold a keyed digest of the arguments, not the arguments.
  assert.equal(store.size, 3);
  for (const url of store.keys()) {
    assert.match(url, /^https:\/\/powder\.example\/mcp\/tools\/find_nearby_stations\?/);
    assert.match(new URL(url).searchParams.get('__pc_input') ?? '', /^[0-9a-f]{64}$/);
    assert.doesNotMatch(decodeURIComponent(url), /36\.7|137\.85|latitude/);
  }
});

test('the sitemap index reads no D1, and child sitemaps are cached at the edge without reading D1 on a hit', async (t) => {
  const { fetch, queries, revisionReads, store } = fixture(t);
  const index = await fetch(new Request('https://powder.example/sitemap.xml'));
  assert.ok((await index.text()).includes('<loc>https://powder.example/sitemap-stations.xml</loc>'));
  assert.equal(queries.mock.callCount(), 0);

  const sitemap = () => fetch(new Request('https://powder.example/sitemap-stations.xml'));
  const miss = await sitemap();
  assert.equal(miss.headers.get('x-powdercrawl-cache'), 'miss');
  assert.equal(miss.headers.get('cache-control'), 'public, max-age=3600');
  const body = await miss.text();
  const reads = queries.mock.callCount();
  assert.ok(reads > 0);
  const stored = store.get('https://powder.example/sitemap-stations.xml?__pc_build=first-build');
  assert.equal(stored?.headers.get('cache-control'), 'public, max-age=86400');

  const hit = await sitemap();
  assert.equal(hit.headers.get('x-powdercrawl-cache'), 'hit');
  assert.equal(hit.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(await hit.text(), body);
  assert.equal(queries.mock.callCount(), reads);
  assert.equal(revisionReads.mock.callCount(), 0);
});

for (const path of ['/stations', '/regions']) {
  test(`${path} is cached by build and representation without reading D1 on a hit`, async (t) => {
    const { fetch, queries, revisionReads, version, publish } = fixture(t);
    let now = Date.parse('2026-12-08T12:59:00+09:00');
    t.mock.method(Date, 'now', () => now);
    const views = [
      { path, lang: 'ja', accept: 'text/html', type: 'text/html' },
      { path, lang: 'ja', accept: 'text/markdown', type: 'text/markdown' },
      { path: '/en' + path, lang: 'en', accept: 'text/html', type: 'text/html' },
      { path: '/en' + path + '.md', lang: 'en', accept: 'text/html', type: 'text/markdown' },
    ];
    const request = (view: (typeof views)[number]) =>
      fetch(new Request('https://powder.example' + view.path, { headers: { Accept: view.accept } }));

    for (const view of views) {
      const miss = await request(view);
      assert.equal(miss.headers.get('x-powdercrawl-cache'), 'miss');
      assert.equal(miss.headers.get('content-type'), view.type + '; charset=utf-8');
      assert.equal(miss.headers.get('content-language'), view.lang);
    }
    assert.equal(queries.mock.callCount(), views.length);
    assert.equal(revisionReads.mock.callCount(), 0);

    publish();
    now += 2 * 60_000;
    for (const view of views) {
      const hit = await request(view);
      assert.equal(hit.headers.get('x-powdercrawl-cache'), 'hit');
      assert.equal(hit.headers.get('content-type'), view.type + '; charset=utf-8');
      assert.equal(hit.headers.get('content-language'), view.lang);
    }
    assert.equal(queries.mock.callCount(), views.length);
    assert.equal(revisionReads.mock.callCount(), 0);

    version.id = 'next-build';
    const rebuilt = await request(views[0]);
    assert.equal(rebuilt.headers.get('x-powdercrawl-cache'), 'miss');
    assert.equal(queries.mock.callCount(), views.length + 1);
    assert.equal(revisionReads.mock.callCount(), 0);
  });
}

test('catalog requests with a query bypass the edge cache', async (t) => {
  const { fetch, store, queries, revisionReads } = fixture(t);
  for (const path of ['/stations?q=長野', '/regions?q=長野']) {
    const response = await fetch(new Request('https://powder.example' + path));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-powdercrawl-cache'), null);
  }
  assert.equal(store.size, 0);
  assert.equal(queries.mock.callCount(), 2);
  assert.equal(revisionReads.mock.callCount(), 0);
});
