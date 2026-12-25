import assert from 'node:assert/strict';
import test from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';
import { createWebApp } from '../../apps/worker/src/web';
import { cacheable } from '../../apps/worker/src/web/cache';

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

const nearbySnow = '/observations/nearby-snow';

test('nearby snow offers a local search and escapes an unmatched name', async () => {
  for (const prefix of ['', '/en']) {
    const path = prefix + nearbySnow;
    const entry = await get(path);
    assert.equal(entry.status, 200);
    assert.ok((await entry.text()).includes('method="get" action="' + path + '"'));
    const search = new URLSearchParams({ q: '"><img src=x>' });
    const response = await get(path + '?' + search);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
    assert.equal(cacheable(nearbySnow, new URL(path + '?' + search, origin)), false);
    const body = await response.text();
    assert.ok(body.includes(prefix ? 'No matching destination' : '該当する地点が見つかりません'));
    assert.ok(body.includes('value="&quot;&gt;&lt;img src=x&gt;"'));
    assert.ok(!body.includes('<img src=x>'));
  }
});

test('nearby snow keeps the locale and search settings when choosing between namesakes', async () => {
  const options = '&point=base&period_hours=6&radius_km=20&limit=2';
  const search = '?q=' + encodeURIComponent('赤倉温泉スキー場') + options;
  const html = await (await get('/en' + nearbySnow + search)).text();
  assert.ok(html.includes('Showing 1–2 of 2 matches.'));
  assert.ok(html.includes('最上町, Yamagata') && html.includes('妙高市, Niigata'));
  assert.ok(html.includes('href="' + nearbySnow + search.replaceAll('&', '&amp;') + '"'));
  const markdown = await (await get(nearbySnow + '.md' + search)).text();
  assert.ok(markdown.includes('山麓') && markdown.includes('全2件中 1〜2件'));
  for (const id of ['ski-000199', 'ski-000269']) {
    const path = nearbySnow + '?place_id=' + id + options;
    assert.ok(html.includes('href="' + origin + '/en' + path.replaceAll('&', '&amp;') + '"'));
    assert.ok(markdown.includes('[赤倉温泉スキー場](' + origin + path + ')'));
  }
});

test('nearby snow keeps the chosen kind of place across searches and pages', async () => {
  const search = '?q=' + encodeURIComponent('山') + '&kind=mountain';
  const html = await (await get(nearbySnow + search)).text();
  assert.ok(html.includes('山から雪を探す'));
  assert.ok(html.includes('<input type="hidden" name="kind" value="mountain">'));
  assert.ok(html.includes('href="' + origin + nearbySnow + search.replace('&', '&amp;') + '&amp;offset=20"'));
  assert.ok(html.includes('href="' + nearbySnow + '?q=' + encodeURIComponent('山') + '"'));
  const resorts = await (await get('/en' + nearbySnow + '.md?q=白馬&kind=ski_resort')).text();
  assert.ok(resorts.includes('Snow near ski resorts'));
  assert.ok(resorts.includes('place_id=ski-') && !resorts.includes('place_id=mountain-'));
});

test('nearby snow paginates candidates and never auto-selects a partial match', async () => {
  const one = await (await get(nearbySnow + '.md?q=八方尾根')).text();
  assert.ok(one.includes('候補は1件です。'));
  assert.ok(one.includes('[白馬八方尾根スキー場](' + origin + nearbySnow + '?place_id=ski-000360)'));
  const search = '?q=' + encodeURIComponent('城山') + '&limit=2';
  const page = await (await get(nearbySnow + '.md' + search + '&offset=20')).text();
  assert.ok(page.includes('21〜40件'));
  assert.equal(page.match(/\?place_id=mountain-\d+&limit=2/g)?.length, 20);
  for (const offset of [0, 40]) assert.ok(page.includes(nearbySnow + search + '&offset=' + offset));
  const empty = await (await get(nearbySnow + '.md' + search + '&offset=9999')).text();
  assert.ok(empty.includes('これ以上の候補はありません。'));
  assert.ok(empty.includes(nearbySnow + search + '&offset=0'));
});

test('nearby snow rejects invalid place or station parameters before querying D1', async () => {
  for (const params of [
    'q=',
    'q=' + 'x'.repeat(101),
    'q=白馬岳&place_id=mountain-000465',
    'q=白馬岳&q=礼文岳',
    'place_id=ski-000199&place_id=ski-000269',
    'place_id=unknown',
    'q=白馬岳&point=base',
    'q=八方&point=invalid',
    'q=八方&offset=-1',
    'q=八方&radius_km=201',
    'q=八方&radius_km=0',
    'q=八方&period_hours=2',
    'q=八方&limit=1.5',
    'q=八方&kind=resort',
    'q=八方&kind=mountain&kind=ski_resort',
    'place_id=ski-000199&kind=ski_resort',
  ]) {
    const response = await get('/en' + nearbySnow + '?' + params);
    assert.equal(response.status, 400, params);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok((await response.text()).includes('href="/en' + nearbySnow + '"'));
  }
});
