import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCell, snowCoverSchema } from '../../apps/worker/src/viirs/service';
import { createWebApp } from '../../apps/worker/src/web';

const app = createWebApp();
const origin = 'https://powder.example';
const granule = 'VJ110A1F.A2026360.h29v05.002.2026361073115.h5';
const days = ['2026-12-26', '2026-12-25'].map((date) => ({
  date,
  retrievedAt: '2026-12-27T13:47:56Z',
  tiles: { h29v05: granule },
}));
const location = '?latitude=36.7&longitude=137.83';
const api = '/api/snow-cover';

function setup(bytes = [50, 0]) {
  const keys: string[] = [];
  const RAW = {
    async get(key: string, options?: R2GetOptions) {
      keys.push(key);
      if (key === 'viirs/v1/index.json') return Response.json({ days });
      if (key.endsWith('/h29v05.bin')) {
        assert.deepEqual(options?.range, { offset: 5934304, length: 2 });
        return new Response(Uint8Array.from(bytes));
      }
      if (key.endsWith('.png')) return { body: Uint8Array.of(137, 80, 78, 71), httpEtag: '"tile"' };
      return null;
    },
  };
  const get = (path: string, headers = {}) => app.request(origin + path, { headers }, { RAW });
  return { keys, get };
}

test('native indices agree with XDim and YDim from NOAA-20 granules, including latitude boundaries', () => {
  for (const [lat, lon, tile, row, col] of [
    [45.5, 141.9, 'h27v04', 1349, 2837],
    [43.6635, 142.8542, 'h28v04', 1900, 1002],
    [36.7, 137.83, 'h29v05', 989, 152],
    [36.69999, 137.83, 'h29v05', 990, 152],
    [24.34, 124.16, 'h29v06', 1697, 937],
  ] as const) {
    assert.deepEqual(nativeCell(lat, lon), { tile, offset: 2 * (row * 3000 + col) });
  }
});

test('JSON, HTML without JavaScript, Markdown and citation URLs identify the same observation', async () => {
  const { get, keys } = setup([53, 15]);
  const response = await get(api + location + '&lang=en');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const data = snowCoverSchema.parse(await response.json());
  assert.equal(data.point?.snow, true);
  assert.equal(data.point?.observedDate, '2026-12-11');
  assert.equal(data.point?.granule, granule);
  assert.deepEqual(data.dates, ['2026-12-26', '2026-12-25']);
  assert.match(data.url, /\/en\/snow-cover\?date=2026-12-26&latitude=36.7&longitude=137.83$/);
  assert.deepEqual(keys, ['viirs/v1/index.json', 'viirs/v1/2026-12-26/h29v05.bin']);
  for (const accept of ['text/html', 'text/markdown']) {
    const response = await get('/en/snow-cover' + location, { accept });
    const body = await response.text();
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(body, /Observed 2026-12-11/);
    assert.match(body, /NDSI 53/);
    assert.ok(body.includes(data.doi));
    if (accept === 'text/html') {
      assert.match(body, /class="viirs-fallback"/);
      assert.deepEqual(JSON.parse(body.match(/id="viirs-initial">([^<]+)<\/script>/)![1]), data);
    } else assert.doesNotMatch(body, /script|maplibre/);
  }
  assert.equal((await (await get(api + location + '&date=2026-12-25')).json()).point.observedDate, '2026-12-10');
  assert.equal(keys.at(-1), 'viirs/v1/2026-12-25/h29v05.bin');
});

test('snow absence, missing freshness and non-measurement flags stay distinct', async () => {
  for (const [code, cp, snow, age] of [
    [0, 0, false, 0],
    [0, 2, false, 2],
    [1, 0, true, 0],
    [100, 254, true, 254],
    [54, 255, true, null],
    ...[101, 201, 211, 237, 239, 250, 251, 252, 253, 254, 255].map((code) => [code, 1, null, null] as const),
  ] as const) {
    const { get } = setup([code, cp]);
    const { point } = snowCoverSchema.parse(await (await get(api + location)).json());
    assert.equal(point?.code, code);
    assert.equal(point?.snow, snow);
    assert.equal(point?.ndsi, snow === null ? null : code);
    assert.equal(point?.cloudPersistenceDays, age);
    assert.equal(
      point?.observedDate,
      age === null ? null : new Date(Date.parse(days[0].date) - 86400000 * age).toISOString().slice(0, 10),
    );
  }
  const { get, keys } = setup();
  const { point } = await (await get(api + '?latitude=24.3&longitude=153.98')).json();
  assert.equal(point.code, null);
  assert.equal(point.snow, null);
  assert.equal(keys.length, 1);
});

test('validation precedes R2 reads and a missing or truncated file is a service failure', async () => {
  const { get, keys } = setup([50]);
  for (const query of [
    '?date=2026-02-29',
    '?latitude=35',
    '?longitude=140',
    '?latitude=0&longitude=140',
    '?latitude=36&longitude=180',
    '?latitude=36&longitude=0x89',
    location + '&latitude=36',
    '?extra=bad',
  ]) {
    assert.equal((await get(api + query)).status, 400, query);
  }
  assert.equal(keys.length, 0);
  assert.equal((await get(api + '?date=2026-12-01')).status, 404);
  assert.equal((await get(api + location)).status, 503);
  assert.equal((await app.request(origin + api, {}, { RAW: { get: async () => null } })).status, 503);
  assert.equal((await app.request(origin + api, {}, { RAW_WRITES_ENABLED: 'false' })).status, 503);
});

test('only published dates and bounded XYZ keys serve imagery, with browser caching and CORS', async () => {
  const { get, keys } = setup();
  for (const path of [
    'raw/test',
    '2026-12-26/9/512/1.png',
    '2026-12-26/1/1/0.png',
    '2026-12-26/h29v05.bin',
    'index.json',
  ]) {
    assert.equal((await get(api + '/' + path)).status, 404);
  }
  assert.equal(keys.length, 0);
  const path = '/9/451/199.png';
  assert.equal((await get(api + '/2026-12-27' + path)).status, 404);
  assert.deepEqual(keys, ['viirs/v1/index.json']);
  assert.equal((await get(api + '/2026-12-26/2/3/1.png')).status, 200);
  const response = await get(api + '/2026-12-26' + path);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('etag'), '"tile"');
  assert.equal((await get(api + '/2026-12-26' + path, { 'if-none-match': '"tile"' })).status, 304);
});
