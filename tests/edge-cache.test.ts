import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';
import { database } from './support/database';

const origin = 'https://powder.example';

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

// The Worker with a database binding, returning each response after its waitUntil work.
function serve(db: unknown) {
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
  return { fetch, points, version };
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
  return { store, queries, revisionReads, publish: () => revision++, ...serve(db) };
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

test('station directory searches bypass the edge cache, with or without other parameters', async (t) => {
  const { fetch, store, queries, revisionReads } = fixture(t);
  for (const path of ['/stations?q=長野', '/stations?q=長野&utm_source=share']) {
    const response = await fetch(new Request(origin + path));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-powdercrawl-cache'), null);
  }
  assert.equal(store.size, 0);
  assert.equal(queries.mock.callCount(), 2);
  assert.equal(revisionReads.mock.callCount(), 0);
});

test('a cached page redirects a query it does not read, repeats and other spellings before reading D1', async (t) => {
  const { fetch, store, queries, revisionReads } = fixture(t);
  const get = (path: string) => fetch(new Request(origin + path));
  for (const [path, location] of [
    ['/rankings?utm_source=share', '/rankings'],
    ['/en/rankings.md?x=1', '/en/rankings.md'],
    ['/regions?q=長野', '/regions'],
    ['/stations?x=1', '/stations'],
    ['/stations/48141?__pc_format=markdown', '/stations/48141'],
    ['/rankings/snowfall/24h?limit=010&x=1', '/rankings/snowfall/24h?limit=10'],
    // A resolved area moves into the path in the same redirect.
    ['/rankings/snowfall/24h?x=1&region=nagano&limit=0100', '/regions/nagano/rankings/snowfall/24h?limit=100'],
    ['/rankings/snowfall/24h?region=japan&x=1', '/rankings/snowfall/24h'],
    ['/regions/nagano/rankings/snowfall/24h?region=tokyo', '/regions/nagano/rankings/snowfall/24h'],
    ['/en/stations/48141/hourly.md?hours=100&hours=24', '/en/stations/48141/hourly.md?hours=100'],
    ['/stations/48141/daily?days=07', '/stations/48141/daily?days=7'],
    ['/stations/48141/statistics?hours=2.4e1&x=1', '/stations/48141/statistics?hours=24'],
  ]) {
    const response = await get(path);
    assert.equal(response.status, 308, path);
    assert.equal(response.headers.get('location'), origin + location, path);
  }
  assert.equal(queries.mock.callCount(), 0);
  assert.equal(revisionReads.mock.callCount(), 0);
  assert.equal(store.size, 0);
  // A page that rejects the query or is never cached answers it as before.
  for (const [path, status] of [
    ['/stations/48141/hourly?hours=337&x=1', 400],
    ['/rankings/snowfall/24h?region=atlantis&x=1', 404],
    ['/docs?x=1', 200],
    ['/stations/nearby?latitude=36.7&longitude=137.85&x=1', 200],
  ] as const) {
    assert.equal((await get(path)).status, status, path);
  }
  assert.equal(store.size, 0);
});

test('a page query outside the linked choices is cached under its one URL with the same headers', async (t) => {
  const { fetch, store, queries } = fixture(t);
  const url = origin + '/en/rankings/snowfall/24h?limit=37';
  const miss = await fetch(new Request(url));
  assert.equal(miss.headers.get('x-powdercrawl-cache'), 'miss');
  const reads = queries.mock.callCount();
  assert.ok(reads > 0);
  const hit = await fetch(new Request(url));
  assert.equal(hit.headers.get('x-powdercrawl-cache'), 'hit');
  assert.equal(await hit.text(), await miss.text());
  for (const response of [miss, hit]) {
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
    assert.equal(
      response.headers.get('link'),
      '<' +
        origin +
        '/en/rankings/snowfall/24h>; rel="canonical", <' +
        origin +
        '/en/rankings/snowfall/24h.md?limit=37>; rel="alternate"; type="text/markdown"',
    );
  }
  const spelled = await fetch(new Request(origin + '/en/rankings/snowfall/24h?limit=037&utm_source=share'));
  assert.equal(spelled.status, 308);
  assert.equal(spelled.headers.get('location'), url);
  assert.equal(queries.mock.callCount(), reads);
  assert.deepEqual(
    [...store.keys()].map((key) => new URL(key).searchParams.get('limit')),
    ['37'],
  );
});

test('MCP citation URLs with any window or limit are served as they are and cached', async (t) => {
  const store = edgeCache(t);
  const db = await database(t);
  const { fetch } = serve(db);
  const now = Date.parse('2026-12-08T12:30:00+09:00');
  t.mock.method(Date, 'now', () => now);
  const data = new SnowData(db, origin, 'en', now);
  const statistics = await data.statistics('48141', 18);
  assert.ok(statistics);
  // Each citation with the page URL its canonical link names: only statistics keep their query.
  const citations = [
    [(await data.history('48141', 100))?.url, origin + '/en/stations/48141/hourly'],
    [(await data.dailyHistory('48141', 3))?.url, origin + '/en/stations/48141/daily'],
    [statistics.url, statistics.url],
    [statistics.historyUrl, origin + '/en/stations/48141/hourly'],
    [
      (await data.rankings({ region: 'nagano', hours: 48, limit: 37 })).url,
      origin + '/en/regions/nagano/rankings/snowfall/48h',
    ],
    [(await data.rankings({ limit: 7 })).url, origin + '/en/rankings/snowfall/24h'],
  ];
  assert.deepEqual(
    citations.map(([url]) => url && new URL(url).search),
    ['?hours=100', '?days=3', '?hours=18', '?hours=18', '?limit=37', '?limit=7'],
  );
  for (const [url, canonical] of citations) {
    assert.ok(url);
    const miss = await fetch(new Request(url));
    assert.equal(miss.status, 200, url);
    assert.equal(miss.headers.get('x-powdercrawl-cache'), 'miss', url);
    assert.ok(miss.headers.get('link')?.startsWith('<' + canonical + '>; rel="canonical", '), url);
    assert.equal(miss.headers.get('x-robots-tag'), 'noindex, follow', url);
    const hit = await fetch(new Request(url));
    assert.equal(hit.headers.get('x-powdercrawl-cache'), 'hit', url);
  }
  assert.equal(store.size, citations.length);
});
