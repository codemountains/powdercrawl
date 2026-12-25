import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { forgetRevision, revisionReuseMs } from '../../apps/worker/src/web/cache';
import { releaseReport } from '../../scripts/release/report.mjs';
import { database, fakeD1 } from '../support/database';

const origin = 'https://powder.example';

function edgeCache(t: test.TestContext) {
  const store = new Map<string, Response>();
  const cache = {
    async match(request: Request) {
      return store.get(request.url)?.clone();
    },
    // A write completes later, as in Workers, so only one the request holds with waitUntil is
    // sure to land before the next request.
    async put(request: Request, response: Response) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      store.set(request.url, response);
    },
  };
  Object.defineProperty(globalThis, 'caches', { value: { default: cache }, configurable: true });
  t.after(() => {
    delete (globalThis as { caches?: unknown }).caches;
  });
  return store;
}

const revisionKey = origin + '/__powdercrawl/web-revision';

/** The stored pages and tool results, without the revision that isolates share. */
function results(store: Map<string, Response>) {
  return [...store.keys()].filter((url) => !url.startsWith(revisionKey));
}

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
  return { fetch, points, version, env };
}

function isolate(revision: () => number, bookmark: string | null = null) {
  const revisionReads = mock.fn(async () => ({
    results: [{ version: revision(), cache_secret: 'test-secret' }],
    meta: { rows_read: 1 },
  }));
  const queries = mock.fn(async () => ({ results: [], meta: { rows_read: 0 } }));
  const db = fakeD1(
    {
      prepare: (sql: string) =>
        sql.includes('web_revision') ? { all: revisionReads } : { all: queries, bind: () => ({ all: queries }) },
    },
    bookmark,
  );
  return { revisionReads, sessions: db.sessions, ...serve(db) };
}

function fixture(t: test.TestContext) {
  const store = edgeCache(t);
  let revision = 1;
  const revisionReads = mock.fn(async () => ({
    results: [{ version: revision, cache_secret: 'test-secret' }],
    meta: { rows_read: 1 },
  }));
  const queries = mock.fn(async () => ({ results: [], meta: { rows_read: 0 } }));
  const db = fakeD1({
    prepare: (sql: string) =>
      sql.includes('web_revision') ? { all: revisionReads } : { all: queries, bind: () => ({ all: queries }) },
  });
  return { store, queries, revisionReads, publish: () => revision++, ...serve(db) };
}

function callTool(id: number, args: Record<string, unknown>, name = 'find_nearby_stations') {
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
      params: { name, arguments: args },
    }),
  });
}

async function structured(response: Response) {
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

test('upper-air pages and tools share their own revision and roll over at the next scheduled sounding', async (t) => {
  edgeCache(t);
  const db = await database(t);
  const { fetch, points } = serve(db);
  const ref = Date.parse('2026-12-17T00:00:00Z');
  let now = ref + 3600000 + 20 * 60000;
  t.mock.method(Date, 'now', () => now);
  const page = (path: string) => fetch(new Request(origin + path));
  const call = async (name: string, args = {}) => structured(await fetch(callTool(1, args, name)));
  const snapshot = () => call('get_upper_air_observations');
  const history = (args = {}) => call('get_upper_air_history', { wmo_station_id: '47412', ...args });
  assert.equal((await snapshot()).structuredContent.receivedStations, 0);
  assert.doesNotMatch(await (await page('/upper-air')).text(), /"temporalCoverage"/);
  assert.doesNotMatch(await (await page('/upper-air/47412')).text(), /"temporalCoverage"/);
  await page('/rankings');
  assert.equal((await page('/upper-air')).headers.get('x-powdercrawl-cache'), 'hit');
  await db.batch([
    db
      .prepare(`INSERT INTO upper_air_reports(report_id,wmo_id,reference_at,launch_at,bulletin,bbb,update_sequence,cache_modified_at,source_url,fetched_at,body_digest)
      VALUES('a','47412',?,?,'IUKC61RJTD','',0,?,'https://cache.example/file.bufr',?,'digest')`)
      .bind(ref, ref - 1785000, ref + 1, ref + 2),
    db.prepare(
      "INSERT INTO upper_air_levels VALUES ('a',850,248,27155,1479,178,76,23891), ('a',700,600,NULL,2990,0,0,27315)",
    ),
    db.prepare("INSERT INTO upper_air_current VALUES(?,'47412','a',?)").bind(ref, ref + 3),
    db
      .prepare(`INSERT INTO upper_air_reports(report_id,wmo_id,reference_at,launch_at,bulletin,bbb,update_sequence,cache_modified_at,source_url,fetched_at,body_digest)
      VALUES('b','47418',?,?,'IUSC62RJTD','',0,?,'https://cache.example/late.bufr',?,'digest')`)
      .bind(ref, ref - 34_200_000, ref + 1, ref + 2),
    db.prepare(
      "INSERT INTO upper_air_levels VALUES ('b',850,NULL,27000,1500,0,0,NULL), ('b',700,1200,26000,3000,0,0,NULL)",
    ),
    db.prepare("INSERT INTO upper_air_current VALUES(?,'47418','b',?)").bind(ref, ref + 4),
  ]);
  assert.equal((await page('/upper-air')).headers.get('x-powdercrawl-cache'), 'hit');
  now += revisionReuseMs;
  assert.equal((await page('/rankings')).headers.get('x-powdercrawl-cache'), 'hit');
  assert.equal((await page('/upper-air')).headers.get('x-powdercrawl-cache'), 'miss');
  const result = (await snapshot()).structuredContent;
  assert.equal(result.receivedStations, 2);
  assert.equal(result.source.policy, 'core');
  const station = result.stations.find((s: { wmoStationId: string }) => s.wmoStationId === '47412');
  const filtered = (await history({ days: 1, pressure_hpa: 850 })).structuredContent;
  assert.deepEqual(filtered.observations.at(-1).levels, [station.levels[0]]);
  assert.equal(filtered.observations.at(-1).levels[0].temperatureC, -1.6);
  assert.equal(filtered.station.url + '#sounding-2026-12-17-09', station.url);
  const late = result.stations.find((s: { wmoStationId: string }) => s.wmoStationId === '47418');
  assert.deepEqual(
    [...station.levels, ...late.levels].map((l: { levelAt: string | null }) => l.levelAt),
    ['2026-12-17T08:34:23+09:00', '2026-12-17T08:40:15+09:00', null, null, '2026-12-16T23:50:00+09:00', null],
  );
  for (const prefix of ['', '/en']) {
    const ja = !prefix;
    for (const suffix of ['', '.md']) {
      const html = !suffix;
      const national = await (await page(prefix + '/upper-air' + suffix)).text();
      assert.ok(national.includes(prefix + '/upper-air/47412#sounding-2026-12-17-09'));
      assert.ok(national.includes(ja ? '未着' : 'Not received'));
      assert.ok(national.includes(ja ? '通過日時' : 'passed that pressure level'));
      assert.ok(!national.includes(ja ? 'Powdercrawl 公開' : 'Published by Powdercrawl'));
      const otherDay = ja ? '2026年12月16日 23:50:00' : 'Dec 16, 2026 23:50:00';
      const nationalTimes = html
        ? [
            '<time datetime="2026-12-17T08:34:23+09:00">08:34:23</time>',
            '<time datetime="2026-12-17T08:40:15+09:00">08:40:15</time>',
            '<time datetime="2026-12-16T23:50:00+09:00">' + otherDay + '</time>',
          ]
        : [
            ...['-1.60 °C', '-34.24 °C', '6.2 %'].map(
              (value) => value + ' · ' + (ja ? '2026年12月17日' : 'Dec 17, 2026') + ' 08:34:23 JST',
            ),
            (ja ? '欠測 · 2026年12月17日' : 'Missing · Dec 17, 2026') + ' 08:40:15 JST',
            ja ? '指定面なし · —' : 'Level absent · —',
            '-3.15 °C · ' + (ja ? '不明' : 'Unknown'),
            '-13.15 °C · ' + otherDay + ' JST',
          ];
      for (const expected of nationalTimes) assert.ok(national.includes(expected), expected);
      const site = await (await page(prefix + '/upper-air/47412' + suffix)).text();
      for (const text of [national, site]) {
        for (const value of [
          '-34.24 °C',
          '0.00 °C',
          '6.2 %',
          ja ? '相対湿度（算出）' : 'Relative humidity (calculated)',
        ])
          assert.ok(text.includes(value), value);
        if (html) assert.ok(text.includes('"temporalCoverage":"2026-12-17T09:00:00+09:00"'));
      }
      assert.ok(site.includes(ja ? 'Powdercrawl 公開' : 'Published by Powdercrawl'));
      const lateSite = await (await page(prefix + '/upper-air/47418' + suffix)).text();
      assert.ok(lateSite.includes(otherDay + ' JST'));
      assert.ok(lateSite.includes(ja ? '不明' : 'Unknown'));
      for (const expected of [
        '-1.60 °C',
        '1479 gpm',
        '178°',
        '7.6 m/s',
        (ja ? '2026年12月17日' : 'Dec 17, 2026') + ' 08:30:15 JST',
        (ja ? '2026年12月17日' : 'Dec 17, 2026') + ' 08:34:23 JST',
        ja ? '通過日時' : 'Time at level',
        'IUKC61RJTD',
        ja ? '指定面なし' : 'Level absent',
        ja ? '欠測' : 'Missing',
      ]) {
        assert.ok(site.includes(expected), expected);
      }
      assert.match(national, /-1\.60 °C/);
    }
  }
  await db.prepare('UPDATE web_revision SET version=version+1').run();
  assert.equal((await page('/upper-air')).headers.get('x-powdercrawl-cache'), 'hit');
  await snapshot();
  assert.equal(points.at(-1)?.blobs?.[1], 'hit');
  now = ref + 12 * 3600000;
  assert.equal((await page('/upper-air')).headers.get('x-powdercrawl-cache'), 'miss');
  const latest = (await snapshot()).structuredContent;
  assert.equal(latest.referenceAt, result.referenceAt);
  assert.equal(latest.latestScheduledAt, jstTimestamp(now));
  assert.equal(points.at(-1)?.blobs?.[1], 'miss');
  assert.equal((await history({ days: 8 })).isError, true);
  assert.equal((await history({ pressure_hpa: 925 })).isError, true);
  assert.match((await history({ wmo_station_id: '48141' })).content[0].text, /get_upper_air_observations/);
  const missing = await page('/upper-air/48141.md');
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /WMO地点番号/);
});

test('MCP tool results are served from the edge cache until the next publication or build', async (t) => {
  const { fetch, queries, revisionReads, points, publish, store, version } = fixture(t);
  let now = Date.parse('2026-12-08T12:30:00+09:00');
  t.mock.method(Date, 'now', () => now);
  const args = { latitude: 36.7, longitude: 137.85 };
  const first = await structured(await fetch(callTool(1, args)));
  assert.equal(queries.mock.callCount(), 1);

  const second = await structured(await fetch(callTool(2, { ...args, limit: 20 })));
  assert.deepEqual(second, first);
  assert.ok(JSON.parse(second.content[1].text).toolsRevision);
  assert.equal(queries.mock.callCount(), 1);
  assert.equal(revisionReads.mock.callCount(), 1, 'the isolate reuses the revision it read');

  await fetch(callTool(3, { ...args, limit: 5 }));
  assert.equal(queries.mock.callCount(), 2, 'other arguments are a separate entry');

  publish();
  await fetch(callTool(4, args));
  assert.equal(queries.mock.callCount(), 2, 'a publication applies once the reuse time has passed');
  now += revisionReuseMs;
  await fetch(callTool(5, args));
  assert.equal(revisionReads.mock.callCount(), 2);
  assert.equal(queries.mock.callCount(), 3, 'a publication starts a new generation');
  assert.deepEqual(
    points.map(({ blobs }) => blobs),
    [
      ['ok', 'miss'],
      ['ok', 'hit'],
      ['ok', 'miss'],
      ['ok', 'hit'],
      ['ok', 'miss'],
    ],
  );
  assert.equal(results(store).length, 3);
  for (const url of results(store)) {
    assert.match(url, /^https:\/\/powder\.example\/mcp\/tools\/find_nearby_stations\?/);
    assert.match(new URL(url).searchParams.get('__pc_input') ?? '', /^[0-9a-f]{64}$/);
    assert.doesNotMatch(decodeURIComponent(url), /36\.7|137\.85|latitude/);
  }
  version.id = 'next-build';
  const rebuilt = await structured(await fetch(callTool(6, args)));
  assert.equal(points.at(-1)?.blobs?.[1], 'miss', 'a deployment cannot reuse the previous tool update');
  assert.deepEqual(rebuilt.content[1], first.content[1]);
});

test('nearby snow keeps search settings separate and refreshes station readings after publication', async (t) => {
  const store = edgeCache(t);
  const db = await database(t);
  const { fetch, points } = serve(db);
  let now = Date.parse('2026-12-08T12:30:00+09:00');
  t.mock.method(Date, 'now', () => now);
  const args = { query: '白馬岳' };
  const snow = async (params: Record<string, unknown> = args) =>
    (await structured(await fetch(callTool(1, params, 'get_nearby_snow')))).structuredContent;
  const initial = await snow();
  assert.equal(initial.rows[0].station.id, '48141');
  assert.equal(initial.rows[0].snowfall.value, null);
  assert.deepEqual(await snow({ ...args, period_hours: 24, limit: 5, radius_km: 50 }), initial);
  assert.equal(points.at(-1)?.blobs?.[1], 'hit');
  assert.equal((await snow({ ...args, radius_km: 1 })).status, 'no_stations');
  assert.equal((await snow({ ...args, limit: 1 })).rows.length, 1);
  assert.equal((await snow({ ...args, period_hours: 3 })).hours, 3);
  const resort = { query: 'ニセコアンヌプリ国際スキー場' };
  assert.equal((await snow(resort)).place.point, 'upper');
  assert.equal((await snow({ ...resort, point: 'base' })).place.point, 'base');
  assert.equal(results(store).length, 6);
  for (const url of results(store)) assert.doesNotMatch(decodeURIComponent(url), /白馬岳|ニセコ/);
  await db
    .prepare(`INSERT INTO observations (station_id, observed_at, snow_depth, snow_depth_quality,
      snow_depth_status, snowfall_24h, snowfall_24h_quality, snowfall_24h_status, extras, fetched_at, published_at)
      VALUES ('48141', ?, 47, 8, 'observed', 23, 8, 'observed', '{}', ?, ?)`)
    .bind(now - 1800000, now, now)
    .run();
  await db.prepare('UPDATE web_revision SET version=version+1').run();
  assert.deepEqual(await snow(), initial);
  now += revisionReuseMs;
  const refreshed = await snow();
  assert.equal(refreshed.rows[0].snowfall.value, 23);
  assert.equal(refreshed.rows[0].observation.snowDepth.value, 47);
  assert.equal(points.at(-1)?.blobs?.[1], 'miss');
});

test('isolates in one location share the revision they read until the reuse time from that read', async (t) => {
  edgeCache(t);
  let published = 1;
  const first = isolate(() => published);
  const second = isolate(() => published);
  const start = Date.parse('2026-12-08T12:30:00+09:00');
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const args = { latitude: 36.7, longitude: 137.85 };
  await structured(await first.fetch(callTool(1, args)));
  assert.equal(first.revisionReads.mock.callCount(), 1);

  now = start + revisionReuseMs - 1;
  await structured(await second.fetch(callTool(2, args)));
  assert.equal(second.revisionReads.mock.callCount(), 0, 'another isolate reuses the revision of this location');
  assert.equal(second.points.at(-1)?.blobs?.[1], 'hit');

  published++;
  now = start + revisionReuseMs;
  await structured(await second.fetch(callTool(3, args)));
  assert.equal(second.revisionReads.mock.callCount(), 1, 'a shared revision expires with the read it came from');
  assert.equal(second.points.at(-1)?.blobs?.[1], 'miss');
});

test('a revision read for a cached result still reaches the other isolates in the location', async (t) => {
  edgeCache(t);
  const [first, second, third] = [isolate(() => 1), isolate(() => 1), isolate(() => 1)];
  const start = Date.parse('2026-12-08T12:30:00+09:00');
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const args = { latitude: 36.7, longitude: 137.85 };
  await structured(await first.fetch(callTool(1, args)));
  now = start + revisionReuseMs;
  await structured(await second.fetch(callTool(2, args)));
  assert.equal(second.revisionReads.mock.callCount(), 1);
  assert.equal(second.points.at(-1)?.blobs?.[1], 'hit', 'the result itself was cached');
  await structured(await third.fetch(callTool(3, args)));
  assert.equal(third.revisionReads.mock.callCount(), 0);
});

test('data cached under a revision is read from D1 at the position of that revision or later', async (t) => {
  edgeCache(t);
  const first = isolate(() => 1, 'at-revision-1');
  const second = isolate(() => 1, 'elsewhere');
  t.mock.method(Date, 'now', () => Date.parse('2026-12-08T12:30:00+09:00'));
  await structured(await first.fetch(callTool(1, { latitude: 36.7, longitude: 137.85 })));
  assert.deepEqual(first.sessions, ['first-primary', 'at-revision-1']);
  await structured(await second.fetch(callTool(2, { latitude: 43, longitude: 141 })));
  assert.deepEqual(second.sessions, ['at-revision-1'], 'a revision shared in the location brings its position');
  await second.fetch(new Request(origin + '/upper-air'));
  assert.equal(second.sessions.at(-1), 'at-revision-1');
  await second.fetch(new Request(origin + '/stations'));
  assert.equal(second.sessions.at(-1), 'first-unconstrained', 'the station directory depends on no revision');
});

test('the isolate that ran a Cron trigger reads the revision from D1 and passes it on', async (t) => {
  edgeCache(t);
  let published = 1;
  const cron = isolate(() => published);
  const other = isolate(() => published);
  const now = Date.parse('2026-12-08T12:30:00+09:00');
  t.mock.method(Date, 'now', () => now);
  const args = { latitude: 36.7, longitude: 137.85 };
  const nearby = { ...args, limit: 5 };
  await structured(await cron.fetch(callTool(1, args)));
  await structured(await cron.fetch(callTool(2, nearby)));
  published++;
  forgetRevision({ DB: cron.env.DB } as Env);
  await structured(await cron.fetch(callTool(3, args)));
  assert.equal(cron.revisionReads.mock.callCount(), 2);
  assert.equal(cron.points.at(-1)?.blobs?.[1], 'miss', 'the publishing isolate serves the new generation at once');

  await structured(await other.fetch(callTool(4, nearby)));
  assert.equal(other.revisionReads.mock.callCount(), 0);
  assert.equal(other.points.at(-1)?.blobs?.[1], 'miss', 'other isolates here receive the new generation too');
});

test('the release report counts the logs of an MCP edge cache hit as complete usage', async (t) => {
  const { fetch, points } = fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2026-12-08T12:30:00+09:00'));
  const logs: { message: unknown[] }[] = [];
  for (const level of ['debug', 'error', 'info', 'log', 'warn'] as const) {
    t.mock.method(console, level, (...message: unknown[]) => logs.push({ message }));
  }
  const args = { latitude: 36.7, longitude: 137.85 };
  await structured(await fetch(callTool(1, args)));
  const before = logs.length;
  await structured(await fetch(callTool(2, args)));
  assert.equal(points.at(-1)?.blobs?.[1], 'hit');

  const trace = { event: { request: { headers: { 'cf-ray': 'aa' } } }, outcome: 'ok', logs: logs.slice(before) };
  const probe = { surface: 'mcp', operation: 'nearby', lang: 'ja', format: 'mcp', cache: null, rayId: 'aa', ok: true };
  const report = await releaseReport([trace], [probe]);
  assert.equal(report.coverage.matchedProbes, 1);
  assert.equal(report.coverage.incompleteUsage, 0);
  assert.equal(report.groups[0].usageSamples, 1);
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

test('the ski resort and mountain lists never read D1 and are cached by build', async (t) => {
  const { fetch, queries, revisionReads, version, publish } = fixture(t);
  const paths = ['/ski-resorts', '/en/mountains.md', '/mountains/nagano'];
  const request = async (path: string) => {
    const response = await fetch(new Request(origin + path));
    assert.equal(response.status, 200);
    return [response.headers.get('x-powdercrawl-cache'), await response.text()];
  };
  const bodies = new Set<string | null>();
  for (const path of paths) {
    const [state, body] = await request(path);
    assert.equal(state, 'miss');
    bodies.add(body);
    publish();
    assert.deepEqual(await request(path), ['hit', body]);
  }
  assert.equal(bodies.size, paths.length);
  version.id = 'next-build';
  for (const path of paths) assert.equal((await request(path))[0], 'miss');
  assert.equal(queries.mock.callCount(), 0);
  assert.equal(revisionReads.mock.callCount(), 0);
});

test('station directory searches bypass the edge cache, with or without other parameters', async (t) => {
  const { fetch, store, revisionReads } = fixture(t);
  const queries = t.mock.method(SnowData.prototype, 'listStations', async () => ({ stations: [], nationwideTotal: 1 }));
  for (const path of ['/stations?q=長野', '/stations?q=長野&utm_source=share']) {
    const response = await fetch(new Request(origin + path));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-powdercrawl-cache'), null);
  }
  assert.equal(results(store).length, 0);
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
  assert.equal(results(store).length, 0);
  for (const [path, status] of [
    ['/stations/48141/hourly?hours=337&x=1', 400],
    ['/rankings/snowfall/24h?region=atlantis&x=1', 404],
    ['/docs?x=1', 200],
    ['/stations/nearby?latitude=36.7&longitude=137.85&x=1', 200],
  ] as const) {
    assert.equal((await get(path)).status, status, path);
  }
  assert.equal(results(store).length, 0);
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
    results(store).map((key) => new URL(key).searchParams.get('limit')),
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
  assert.equal(results(store).length, citations.length);
});
