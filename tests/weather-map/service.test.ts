import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Env } from '../../apps/worker/src/env';
import { createMcpApp } from '../../apps/worker/src/mcp';
import { parseAnalysis } from '../../apps/worker/src/weather-map/analysis';
import { weatherMap } from '../../apps/worker/src/weather-map/map';
import { compactHour, weatherMapIndex } from '../../apps/worker/src/weather-map/schema';
import { reliefOrigin } from '../../apps/worker/src/weather-map/service';
import { createWebApp } from '../../apps/worker/src/web';
import { routeName } from '../../apps/worker/src/web/route-name';

const site = 'https://powder.example';
const api = '/api/weather-map';
const page = '/forecast/map';
const name = 'show_weather_map';
const target = 'https://www.jma.go.jp/bosai/jmatile/data/snow/';
const now = Date.parse('2027-01-02T12:19:00Z');
const checked = '2027-01-02T12:19:00Z';
const time = (hours: number) => new Date(now + hours * 3600000).toISOString().slice(0, 13) + ':00:00Z';
const stamp = (offset: number) => compactHour(time(offset)) + '0000';
const row = (offset: number) => ({
  basetime: stamp(offset),
  validtime: stamp(offset),
  elements: ['snowf03h', 'snowf03h_nd'],
});
const analysis = [
  row(-2),
  row(0),
  row(-1),
  row(0),
  row(-24),
  row(-25),
  row(1),
  { ...row(0), validtime: stamp(1) },
  { ...row(-3), basetime: stamp(-5) },
  { ...row(-4), elements: ['snowd'] },
];
const frame = (model: string, offset: number, start = -6) => ({
  model,
  run: time(start),
  time: time(offset),
  step: start === offset ? 0 : 1,
  width: 2,
  height: 2,
  grid: 'surface',
  fields: start === offset ? ['u', 'v'] : [...(model === 'msm' ? [] : ['snow']), 'precipitation', 'u', 'v'],
  path: model + '/' + compactHour(time(start)) + '/' + compactHour(time(offset)) + '-surface.bin',
});
const future = ['icon', 'msm', 'ifs', 'gfs'].map((model) => ({
  ...frame(model, 1),
  ...(model === 'icon' ? { retrievedAt: time(-2) } : {}),
}));
const retained = [frame('msm', -3, -3), ...future, frame('icon', 48)];
const manifest = {
  retrievedAt: time(0),
  frames: [...retained, frame('icon', 49), frame('msm', -25, -25), frame('icon', -1)],
};
const ctx = { waitUntil() {} } as unknown as ExecutionContext;

function fixture(t: TestContext) {
  t.mock.method(Date, 'now', () => now);
  const web = createWebApp();
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const mask = { type: 'FeatureCollection', features: [] };
  const fetcher = t.mock.method(globalThis, 'fetch', async (url: string, _options: RequestInit) => {
    if (url === target + 'targetTimes.json') return Response.json(analysis);
    if (url.endsWith('data.geojson')) return Response.json(mask);
    return new Response(png);
  });
  const bytes = gzipSync(Buffer.alloc(64));
  const get = t.mock.fn(async (key: string) => {
    if (key === 'weather-map/v1/index.json') return Response.json(manifest);
    if (key === 'weather-map/v1/' + future[0].path) return { body: bytes, httpEtag: '"frame"' };
    return null;
  });
  const env = { FORECAST_ENABLED: 'true', RAW: { get }, MCP_USAGE: { writeDataPoint() {} } } as unknown as Env;
  const read = (path: string, headers: Record<string, string> = {}) => web.request(site + path, { headers }, env, ctx);
  return { env, get, read, fetcher, bytes, png, mask };
}

test('the time index keeps only valid recent JMA analyses and model grid identities', () => {
  const invalid = { basetime: '20270231110000', validtime: '20270231110000', elements: ['snowf03h'] };
  assert.deepEqual(parseAnalysis([...analysis, invalid, null], now), [-24, -2, -1, 0].map(time));
  assert.deepEqual(parseAnalysis([row(-30)], now), []);
  assert.deepEqual(weatherMapIndex.parse(manifest), manifest);
  for (const entry of [
    { ...future[0], model: 'gfs' },
    { ...future[0], grid: 'upper' },
    { ...future[0], time: time(2) },
    { ...future[0], fields: ['t850'] },
    { ...future[0], fields: ['u', 'u'] },
    { ...future[1], fields: ['snow'] },
    { ...future[0], path: '../secret' },
    frame('ifs', -3, 0),
  ])
    assert.equal(weatherMapIndex.safeParse({ ...manifest, frames: [entry] }).success, false);
});

test('the API drops expired forecasts, serves a partial index, and fails closed without either source', async (t) => {
  const { read, get, fetcher } = fixture(t);
  const response = await read(api);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    retrievedAt: time(0),
    analysisRetrievedAt: checked,
    analysis: [-24, -2, -1, 0].map(time),
    frames: retained,
  });
  get.mock.mockImplementation(async () => Response.json({ retrievedAt: time(-60), frames: [frame('icon', -30, -48)] }));
  const stale = await (await read(api)).json();
  assert.deepEqual(stale.frames, []);
  assert.equal(stale.retrievedAt, checked);
  assert.deepEqual(stale.analysis, [-24, -2, -1, 0].map(time));
  get.mock.mockImplementation(async () => null);
  assert.equal((await read(page)).status, 200);
  fetcher.mock.mockImplementation(async () => new Response(null, { status: 502 }));
  assert.equal((await read(api)).status, 503);
  assert.equal((await read(page)).status, 503);
  get.mock.mockImplementation(async () => Response.json(manifest));
  const onlyGrids = await (await read(api)).json();
  assert.deepEqual(onlyGrids.analysis, []);
  assert.equal(onlyGrids.analysisRetrievedAt, undefined);
  assert.deepEqual(onlyGrids.frames, retained);
  assert.match(await (await read('/en' + page + '.md')).text(), /JMA snowfall analyses are unavailable/);
});

test('the tile proxy uses published analysis hours, fixed JMA URLs and public headers only', async (t) => {
  const { read, get, fetcher, png, mask } = fixture(t);
  const prefix = api + '/snow/' + compactHour(time(0)) + '/';
  const tile = prefix + '8/225/99.png';
  const privateHeaders = {
    Cookie: 'private',
    Authorization: 'secret',
    'CF-Connecting-IP': '192.0.2.8',
    Referer: site + page + '?latitude=36',
  };
  const res = await read(tile, privateHeaders);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), png);
  assert.deepEqual(await (await read(prefix + 'mask.geojson')).json(), mask);
  const base = target + stamp(0) + '/none/' + stamp(0) + '/surf/';
  const calls = fetcher.mock.calls;
  assert.deepEqual(
    calls.map((call) => call.arguments[0]),
    [
      target + 'targetTimes.json',
      base + 'snowf03h/8/225/99.png',
      target + 'targetTimes.json',
      base + 'snowf03h_nd/data.geojson',
    ],
  );
  for (const call of calls) {
    const init = call.arguments[1];
    assert.equal(init.redirect, 'manual');
    assert.doesNotMatch(JSON.stringify(init.headers), /192\.0\.2\.8|private|secret|latitude/);
  }
  for (const path of [
    prefix + '5/25/9.png',
    prefix + '10/0/0.png',
    prefix + '8/225/70.png',
    prefix + '8/225/99.jpg',
    prefix + '0.bin',
    api + '/index.json',
    api + '/unknown/2027010206/2027010213-surface.bin',
  ]) {
    assert.equal((await read(path)).status, 404, path);
  }
  assert.equal((await read(tile + '?url=https://elsewhere.example')).status, 400);
  assert.equal(fetcher.mock.callCount(), 4);
  assert.equal(get.mock.callCount(), 0);
  assert.equal((await read(tile.replace(compactHour(time(0)), compactHour(time(-3))))).status, 404);
  assert.equal(fetcher.mock.callCount(), 5);
  assert.equal(routeName(tile), api + '/snow/:time/:z/:x/:y.png');
  assert.equal(routeName('/en' + page + '.md'), page);
  fetcher.mock.mockImplementation(async (url) =>
    url.endsWith('targetTimes.json') ? Response.json(analysis) : new Response(null, { status: 404 }),
  );
  assert.equal((await read(tile)).status, 204);
  assert.equal((await read(prefix + 'mask.geojson')).status, 503);
  fetcher.mock.mockImplementation(async (url) =>
    url.endsWith('targetTimes.json') ? Response.json(analysis) : new Response('<html>error</html>'),
  );
  assert.equal((await read(tile)).status, 503);
  assert.equal((await read(prefix + 'mask.geojson')).status, 503);
});

test('compressed frame bytes and ETags survive Web routing without a point forecast call', async (t) => {
  const { read, fetcher, bytes } = fixture(t);
  const path = api + '/' + future[0].path;
  const response = await read(path);
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('etag'), '"frame"');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal((await read(path, { 'If-None-Match': '"frame"' })).status, 304);
  assert.equal((await read(api + '/' + future[1].path)).status, 404);
  assert.equal(fetcher.mock.callCount(), 0);
});

test('the Web map validates before reading sources and has a bilingual, no-script alternative', async (t) => {
  const { read, env, fetcher, get } = fixture(t);
  for (const query of [
    'model=gfs&model=icon',
    'latitude=36',
    'latitude=&longitude=130',
    'wind=1',
    'temperature=500',
    'time=not-a-time',
    'time=2027-01-02T00:15:00Z',
    'bad=1',
  ]) {
    assert.equal((await read(page + '?' + query)).status, 400, query);
  }
  assert.equal((await read(page, { Accept: 'application/json' })).status, 406);
  assert.equal(
    (await read('/ja' + page + '.md?wind=false&utm_source=test')).headers.get('location'),
    site + page + '.md?wind=false',
  );
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal(get.mock.callCount(), 0);
  const html = await read('/en' + page + '?model=msm&layer=snow');
  assert.equal(html.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(html.headers.get('content-security-policy')?.includes(reliefOrigin));
  assert.match(await html.text(), /<noscript>.*MSM · Total precipitation.*<\/noscript>/);
  assert.match(await (await read(page, { Accept: 'text/markdown' })).text(), /解析降雪量/);
  assert.match(await (await read('/llms.txt')).text(), /show_weather_map/);
  assert.match(await (await read('/en')).text(), /href="\/en\/forecast\/map"/);
  env.FORECAST_ENABLED = 'false';
  assert.equal((await read(api)).status, 404);
  assert.equal((await read(page)).status, 404);
  assert.doesNotMatch(await (await read('/llms.txt')).text(), /show_weather_map/);
  assert.doesNotMatch(await (await read('/en')).text(), /href="\/en\/forecast\/map"/);
});

for (const ui of [true, false]) {
  test('MCP map shares the Web selection and citation with ' + (ui ? 'MCP Apps' : 'legacy clients'), async (t) => {
    const { env, read, get, fetcher } = fixture(t);
    const mimeType = 'text/html;profile=mcp-app';
    const mcp = createMcpApp();
    const client = new Client(
      { name: 'test', version: '1' },
      {
        versionNegotiation: { mode: ui ? { pin: '2026-07-28' } : 'legacy' },
        capabilities: ui ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } } : {},
      },
    );
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', site), {
        fetch: (url, init) => mcp.request(String(url), init, env, ctx),
      }),
    );
    const tool = (await client.listTools()).tools.find((item) => item.name === name);
    assert.ok(tool?.annotations?.readOnlyHint);
    if (ui) {
      const uri = tool._meta.ui.resourceUri;
      const resource = (await client.readResource({ uri })).contents[0];
      assert.equal(resource.mimeType, mimeType);
      assert.deepEqual(resource._meta.ui.csp, {
        connectDomains: [site, reliefOrigin],
        resourceDomains: [site, reliefOrigin],
      });
      assert.ok(resource.text.includes(weatherMap(site, 'ja', true)));
      assert.ok(!resource.text.includes(time(0)));
    }
    const call = (args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }, { toolDefinition: tool });
    for (const args of [
      { latitude: 34 },
      { longitude: 140 },
      { model: 'jma_seamless' },
      { time: '2027-01-02T00:01:00Z' },
      { temperature: 500 },
    ]) {
      assert.equal((await call(args)).isError, true);
    }
    assert.equal(get.mock.callCount(), 0);
    assert.equal(fetcher.mock.callCount(), 0);
    const first = (await call({})).structuredContent;
    assert.deepEqual([first.retrieval, first.retrievedAt], ['analysis_index', checked]);
    assert.deepEqual(
      [first.model, first.time, first.layer, first.wind, first.temperature],
      ['icon', time(0), 'snow', true, null],
    );
    assert.deepEqual(first.forecastTimes, [time(1), time(48)]);
    for (const model of ['icon', 'ifs', 'gfs', 'msm']) {
      const result = await call({
        model,
        lang: 'en',
        latitude: 36.7,
        longitude: 137.83,
        temperature: 850,
        time: time(1),
        wind: false,
      });
      const data = result.structuredContent;
      assert.deepEqual(JSON.parse(result.content[0].text), data);
      assert.equal(data.model, model);
      assert.equal(data.layer, model === 'msm' ? 'precipitation' : 'snow');
      assert.equal(data.run, time(-6));
      assert.deepEqual(
        [data.retrieval, data.retrievedAt],
        model === 'icon' ? ['forecast_grid', time(-2)] : ['grid_index', time(0)],
      );
      const url = new URL(data.url);
      const body = await (await read(url.pathname + url.search)).text();
      const initial = body.match(/id="weather-map-initial">([^<]+)<\/script>/);
      assert.deepEqual(JSON.parse(initial[1]), data);
    }
  });
}
