import assert from 'node:assert/strict';
import test from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';
import { createWebApp } from '../apps/worker/src/web';
import { cacheable } from '../apps/worker/src/web/cache';

const app = createWebApp();
const origin = 'https://powder.example';
const get = (path: string) => app.request(origin + path, {}, { DB: {} });

test('period rankings keep the format, region and limit when resolving URL aliases', async () => {
  for (const hours of [3, 6, 12, 48, 72]) {
    const path = '/rankings/snowfall/' + hours + 'h';
    const regional = '/regions/nagano' + path;
    const response = await get('/en' + path + '.md?region=nagano&limit=100');
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), origin + '/en' + regional + '.md?limit=100');
    assert.equal(cacheable(regional, new URL(regional + '?limit=100', origin)), true);
    assert.equal(cacheable(regional, new URL(regional + '?limit=7', origin)), true);
    assert.equal(cacheable(regional, new URL(regional + '?limit=07', origin)), false);
  }
  assert.equal((await get('/rankings/snowfall/5h')).status, 404);
  const hokuriku = '/regions/hokuriku-3/rankings/snowfall/24h';
  for (const prefix of ['', '/en']) {
    const query = new URLSearchParams({ region: '北陸3県', limit: '7' });
    const response = await get(prefix + '/rankings/snowfall/24h.md?' + query);
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), origin + prefix + hokuriku + '.md?limit=7');
    assert.ok(cacheable(hokuriku, new URL(hokuriku + '?limit=7', origin)));
  }
});

test('nearby empty results retain the coordinates in HTML, Markdown, and language links', async (t) => {
  const path = '/stations/nearby';
  const query = '?latitude=0&longitude=0&radius_km=1';
  const source = 'https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html';
  t.mock.method(SnowData.prototype, 'nearby', async () => ({
    total: 0,
    stations: [],
    source,
    url: origin + path + query,
  }));
  const html = await get('/en' + path + query);
  assert.equal(html.status, 200);
  assert.equal(
    html.headers.get('link'),
    '<' +
      origin +
      '/en' +
      path +
      query +
      '>; rel="canonical", <' +
      origin +
      '/en' +
      path +
      '.md' +
      query +
      '>; rel="alternate"; type="text/markdown"',
  );
  assert.equal(html.headers.get('x-robots-tag'), 'noindex, follow');
  const body = await html.text();
  assert.ok(body.includes('There are no stations within this radius.'));
  assert.ok(body.includes('href="' + path + query.replaceAll('&', '&amp;') + '"'));
  assert.ok(body.includes('href="/en' + path + '.md' + query.replaceAll('&', '&amp;') + '"'));
  const mdResponse = await get('/en' + path + '.md' + query);
  // The Markdown response points back to the HTML view it represents.
  assert.ok(
    mdResponse.headers
      .get('link')
      ?.endsWith(', <' + origin + '/en' + path + query + '>; rel="alternate"; type="text/html"'),
  );
  const md = await mdResponse.text();
  for (const expected of [
    'Page URL: [Nearby observation stations](' + origin + '/en' + path + query + ')',
    'Center latitude, longitude: 0, 0',
    'Radius: 1 km',
    source,
  ]) {
    assert.ok(md.includes(expected), expected);
  }
  assert.equal(cacheable(path, new URL(path + query, origin)), false);
});

test('malformed web inputs return 400 before querying station data', async () => {
  for (const target of [
    '/stations/nearby?longitude=0',
    '/stations/nearby?latitude=&longitude=0',
    '/stations/nearby?latitude=0&longitude=Infinity',
    '/stations/compare?station_ids=48141,11016&period_hours=8',
    '/stations/48141/statistics?hours=xx',
    '/observations/search?sort=elevation',
    '/observations/search?min_elevation=0x10',
  ]) {
    const response = await get(target);
    assert.equal(response.status, 400, target);
    assert.equal(response.headers.get('cache-control'), 'no-store', target);
  }
});
