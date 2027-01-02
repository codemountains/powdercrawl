import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { measureCron } from '../../apps/worker/src/ingest/shared/usage';
import { clientFamily, describeRpc, errorFields, isNavigation } from '../../apps/worker/src/observability';
import { routeName } from '../../apps/worker/src/web/route-name';
import { database, fakeD1 } from '../support/database';

type Line = Record<string, unknown>;

function captureLogs(t: TestContext) {
  const lines: Line[] = [];
  const raw: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => {
      const text = args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ');
      raw.push(text);
      try {
        lines.push(JSON.parse(text));
      } catch {}
    });
  }
  return { lines, raw, of: (operation: string) => lines.filter((line) => line.operation === operation) };
}

function tracedContext() {
  const attributes: Record<string, unknown> = {};
  const exceptions: unknown[] = [];
  const span = {
    setAttributes: (values: Record<string, unknown>) => Object.assign(attributes, values),
    recordException: (exception: unknown) => exceptions.push(exception),
    setStatus() {},
  };
  const ctx = {
    waitUntil() {},
    passThroughOnException() {},
    props: {},
    tracing: { getActiveSpan: () => span },
  } as unknown as ExecutionContext;
  return { ctx, attributes, exceptions };
}

const allow = { limit: async () => ({ success: true }) };

test('client families name crawlers and agents without keeping the User-Agent', () => {
  const cases: [string | null, string][] = [
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'googlebot'],
    ['Mozilla/5.0 AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1)', 'applebot'],
    [
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
      'gptbot',
    ],
    ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0', 'chatgpt-user'],
    ['openai-mcp/1.0.0', 'openai-mcp'],
    ['Claude-User (claude-code/2.0; +https://support.anthropic.com/)', 'claude-user'],
    ['Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)', 'ahrefsbot'],
    ['Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.com/bot.html)', 'semrushbot'],
    ['Mozilla/5.0 (compatible; SERankingBacklinksBot/1.0; +https://seranking.com/backlinks-crawler)', 'serankingbot'],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 (compatible; meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))',
      'meta-externalagent',
    ],
    ['Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)', 'exabot'],
    ['Mozilla/5.0 (compatible; ExaUser/1.0; +https://exauser.crawler.exa.ai)', 'exabot'],
    ['Better Stack Better Uptime Bot Mozilla/5.0', 'uptime-monitor'],
    ['powdercrawl-release-verification/1.0', 'release-check'],
    ['powdercrawl-release-probe/1.0', 'release-check'],
    ['Mozilla/5.0 (compatible; SomeNewBot/1.0)', 'other-bot'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 'browser'],
    ['node', 'other'],
    [null, 'other'],
  ];
  for (const [userAgent, family] of cases) assert.equal(clientFamily(userAgent), family, String(userAgent));
});

test('error logs describe an unknown region without the region it quotes', async () => {
  const error = await new SnowData({} as D1Database, 'https://powder.example')
    .rankings({ region: 'ZZREGION' })
    .catch((thrown: unknown) => thrown);
  assert.ok(error instanceof RangeError);
  assert.match(error.message, /"ZZREGION"/);
  assert.deepEqual(errorFields(error), { name: 'RangeError', message: 'Unknown region' });
  assert.deepEqual(errorFields(new RangeError('Invalid limit')), { name: 'RangeError', message: 'Invalid limit' });
});

test('route names keep paths to a bounded set of templates', () => {
  const cases: [string, string][] = [
    ['/', '/'],
    ['/en', '/'],
    ['/.md', '/'],
    ['/en/docs/mcp.md', '/docs/mcp'],
    ['/stations', '/stations'],
    ['/stations/48141', '/stations/:id'],
    ['/en/stations/48141/hourly.md', '/stations/:id/hourly'],
    ['/stations/48141/daily', '/stations/:id/daily'],
    ['/stations/48141/statistics', '/stations/:id/statistics'],
    ['/stations/nearby', '/stations/nearby'],
    ['/regions/hokkaido', '/regions/:area'],
    ['/en/ski-resorts.md', '/ski-resorts'],
    ['/mountains/nagano', '/mountains/:prefecture'],
    ['/rankings/snowfall/24h', '/rankings/snowfall/:hours'],
    ['/regions/hokkaido/rankings/snowfall/72h', '/regions/:area/rankings/snowfall/:hours'],
    ['/observations/search', '/observations/search'],
    ['/sitemap.xml', '/sitemap.xml'],
    ['/robots.txt', '/robots.txt'],
    ['/.well-known/mcp/server-card.json', '/.well-known/mcp/server-card.json'],
    ['/mcp', '/mcp'],
    ['/wp-login.php', 'other'],
    ['/stations/48141/secret-ZZPATH', 'other'],
  ];
  for (const [path, name] of cases) assert.equal(routeName(path), name, path);
});

test('JSON-RPC summaries name only known methods and registered tools', () => {
  const tools = new Set(['search_stations']);
  const call = (name: unknown) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } });
  assert.deepEqual(describeRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, tools), { rpc: 'initialize' });
  assert.deepEqual(describeRpc(call('search_stations'), tools), { rpc: 'tools/call', tool: 'search_stations' });
  assert.deepEqual(describeRpc(call('ZZTOOL'), tools), { rpc: 'tools/call', tool: 'unknown' });
  assert.deepEqual(describeRpc(call(42), tools), { rpc: 'tools/call', tool: 'unknown' });
  assert.deepEqual(describeRpc({ jsonrpc: '2.0', id: 1, method: 'ZZMETHOD' }, tools), { rpc: 'other' });
  assert.deepEqual(describeRpc({ jsonrpc: '2.0', id: 1, result: {} }, tools), { rpc: 'response' });
  assert.deepEqual(describeRpc([call('search_stations')], tools), { rpc: 'batch' });
  assert.deepEqual(describeRpc(undefined, tools), { rpc: 'invalid' });
});

test('each request writes one summary line and span attributes without its query, address or agent', async (t) => {
  const logs = captureLogs(t);
  const db = await database(t);
  const env = { DB: db, REQUEST_LIMIT: allow, READ_LIMIT: allow } as unknown as Env;
  const { ctx, attributes } = tracedContext();
  const response = await worker.fetch(
    new Request('https://powder.example/en/stations/nearby.md?latitude=36.123457&longitude=137.654321', {
      headers: { 'CF-Connecting-IP': '203.0.113.77', 'User-Agent': 'Mozilla/5.0 (compatible; ZZAgentBot/1.0)' },
    }),
    env,
    ctx,
  );
  assert.equal(response.status, 200);
  const [summary] = logs.of('request');
  assert.equal(logs.of('request').length, 1);
  assert.deepEqual(
    { ...summary, durationMs: 0 },
    {
      operation: 'request',
      surface: 'web',
      route: '/stations/nearby',
      method: 'GET',
      status: 200,
      format: 'markdown',
      lang: 'en',
      cache: 'bypass',
      client: 'other-bot',
      rowsRead: summary.rowsRead,
      durationMs: 0,
      isolateFirst: summary.isolateFirst,
    },
  );
  assert.ok(Number.isSafeInteger(summary.rowsRead) && (summary.rowsRead as number) > 0);
  assert.deepEqual(
    logs.raw.filter((line) => /36\.123457|137\.654321|203\.0\.113\.77|ZZAgent/.test(line)),
    [],
  );
  assert.equal(attributes['powdercrawl.route'], '/stations/nearby');
  assert.equal(attributes['powdercrawl.client'], 'other-bot');
  assert.equal(attributes['powdercrawl.rows_read'], summary.rowsRead);
});

test('only pages a browser opens are navigations', () => {
  const open = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
  const cases: [Record<string, string>, boolean][] = [
    [open, true],
    [{ ...open, 'Sec-Purpose': 'prefetch;prerender' }, false],
    [{ ...open, 'Sec-Fetch-Dest': 'iframe' }, false],
    [{ 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }, false],
    [{}, false],
  ];
  for (const [headers, expected] of cases) {
    assert.equal(isNavigation(new Headers(headers)), expected, JSON.stringify(headers));
  }
});

test('the summary line marks a page a browser opens and leaves other requests unmarked', async (t) => {
  const logs = captureLogs(t);
  const env = { DB: await database(t), REQUEST_LIMIT: allow, READ_LIMIT: allow } as unknown as Env;
  const { ctx } = tracedContext();
  const agent = { 'User-Agent': 'Mozilla/5.0 (Macintosh) Safari/605.1.15', Accept: 'text/html' };
  const open = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
  for (const headers of [{ ...agent, ...open }, agent]) {
    await worker.fetch(new Request('https://powder.example/stations', { headers }), env, ctx);
  }
  assert.deepEqual(
    logs.of('request').map(({ client, format, status, navigation }) => ({ client, format, status, navigation })),
    [
      { client: 'browser', format: 'html', status: 200, navigation: true },
      { client: 'browser', format: 'html', status: 200, navigation: undefined },
    ],
  );
});

test('requests over a budget are summarized with the budget they used up', async (t) => {
  const logs = captureLogs(t);
  const deny = { limit: async () => ({ success: false }) };
  const { ctx } = tracedContext();
  const headers = { 'CF-Connecting-IP': '203.0.113.77' };
  const send = (env: Env, path: string, method = 'GET') =>
    worker.fetch(new Request('https://powder.example' + path, { method, headers }), env, ctx);
  const requests = {
    DB: {},
    REQUEST_LIMIT: deny,
    READ_LIMIT: allow,
    SNOW_TILE_LIMIT: deny,
    WEATHER_MAP_LIMIT: deny,
  } as unknown as Env;
  const reads = { DB: {}, REQUEST_LIMIT: allow, READ_LIMIT: deny, READ_LIMIT_MODE: 'enforce' } as unknown as Env;
  const shadow = { DB: await database(t), REQUEST_LIMIT: allow, READ_LIMIT: deny, READ_LIMIT_MODE: 'shadow' };
  const statuses = [
    (await send(requests, '/stations/48141')).status,
    (await send(requests, '/mcp', 'POST')).status,
    (await send(requests, '/api/snow-cover/2026-12-26/2/3/1.png')).status,
    (await send(requests, '/api/weather-map/icon/2026122600/2026122603-surface.bin')).status,
    (await send(reads, '/stations/48141')).status,
    (await send(shadow as unknown as Env, '/stations')).status,
  ];
  assert.deepEqual(statuses, [429, 429, 429, 429, 429, 200]);
  assert.deepEqual(
    logs.of('request').map(({ surface, route, status, limit }) => ({ surface, route, status, limit })),
    [
      { surface: 'limit', route: '/stations/:id', status: 429, limit: 'requests' },
      { surface: 'limit', route: '/mcp', status: 429, limit: 'requests' },
      { surface: 'limit', route: '/api/snow-cover/:date/:z/:x/:y.png', status: 429, limit: 'tiles' },
      { surface: 'limit', route: '/api/weather-map/:model/:run/:frame.bin', status: 429, limit: 'weather-map' },
      { surface: 'limit', route: '/stations/:id', status: 429, limit: 'reads' },
      { surface: 'web', route: '/stations', status: 200, limit: 'reads-shadow' },
    ],
  );
});

test('server errors are logged with the failed request', async (t) => {
  const logs = captureLogs(t);
  const failing = fakeD1({
    prepare() {
      throw new Error('D1_ERROR: database unavailable');
    },
  });
  const env = { DB: failing, REQUEST_LIMIT: allow, READ_LIMIT: allow } as unknown as Env;
  const { ctx, exceptions } = tracedContext();
  const response = await worker.fetch(new Request('https://powder.example/stations'), env, ctx);
  assert.equal(response.status, 500);
  assert.match(await response.text(), /<h1>ページを表示できませんでした<\/h1>/);
  assert.deepEqual(logs.of('error'), [
    { operation: 'error', surface: 'web', error: { name: 'Error', message: 'D1_ERROR: database unavailable' } },
  ]);
  assert.equal(exceptions.length, 1);
  assert.equal(logs.of('request')[0].status, 500);
});

for (const message of ['Network connection lost.', 'D1 DB is overloaded. Requests queued for too long.']) {
  test(`a transient D1 failure is logged and answered with 503 and Retry-After: ${message}`, async (t) => {
    const logs = captureLogs(t);
    const failing = fakeD1({
      prepare() {
        throw new Error('D1_ERROR: ' + message);
      },
    });
    const env = { DB: failing, REQUEST_LIMIT: allow, READ_LIMIT: allow } as unknown as Env;
    const { ctx } = tracedContext();
    const response = await worker.fetch(new Request('https://powder.example/en/stations.md'), env, ctx);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '30');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const page = await response.text();
    assert.equal(page.split('\n')[0], '# Temporarily unavailable');
    assert.match(page, /^- HTTP status: 503 Service Unavailable$/m);
    assert.match(page, /^- Retry-After: 30 seconds$/m);
    assert.equal(logs.of('error').length, 1);
    assert.equal(logs.of('request')[0].status, 503);
  });
}

test('failed scheduled jobs log the error with their usage counters', async (t) => {
  const logs = captureLogs(t);
  await assert.rejects(
    measureCron('hourly', async () => {
      throw new TypeError('fetch failed');
    }),
    TypeError,
  );
  await measureCron('daily', async () => {});
  const [failed, ok] = logs.lines;
  assert.equal(failed.operation, 'hourly');
  assert.equal(failed.outcome, 'failed');
  assert.deepEqual(failed.error, { name: 'TypeError', message: 'fetch failed' });
  assert.equal(ok.outcome, 'ok');
  assert.equal('error' in ok, false);
});
