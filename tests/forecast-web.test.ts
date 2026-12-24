import assert from 'node:assert/strict';
import test from 'node:test';
import { parseInput } from '../apps/worker/src/forecast/provider';
import { createWebApp } from '../apps/worker/src/web';
import { forecastPath, forecastUrl } from '../apps/worker/src/web/model';
import { forecastQuery, forecastView } from '../apps/worker/src/web/pages/forecast';
import { renderPage } from '../apps/worker/src/web/render/page';
import { routeName } from '../apps/worker/src/web/route-name';
import { forecastFixture } from './support/forecast';

const origin = 'https://powder.example';
const point = { latitude: 36.7, longitude: 137.83 };
const fetchedAt = '2026-12-22T06:32:01+09:00';
const app = createWebApp();
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

test('a forecast citation keeps the exact coordinates and selections across languages and formats', () => {
  for (const request of [
    parseInput(point),
    parseInput({ ...point, elevation: 0, models: ['gfs_seamless'], hourly: ['snowfall'] }),
  ]) {
    for (const lang of ['en', 'ja'] as const) {
      const url = new URL(forecastUrl(origin, lang, request));
      assert.equal(url.pathname, lang === 'en' ? '/en/forecast' : '/forecast');
      assert.equal(routeName(url.pathname + '.md'), forecastPath);
      assert.deepEqual(forecastQuery(url.searchParams), request);
    }
  }
});

test('each forecast model keeps the upstream units, JST hours, zero and missing values', () => {
  const request = parseInput({
    ...point,
    models: ['jma_seamless', 'gfs_seamless'],
    hourly: ['snowfall', 'snow_depth'],
    forecast_days: 1,
  });
  const fixture = forecastFixture(request, Date.parse(fetchedAt));
  fixture.hourly.snow_depth_gfs_seamless[2] = 0.728;
  const modelMetadata = {
    jma_seamless: { latitude: 36.65, longitude: 137.75, elevation: 728, fetchedAt: '2026-12-22T07:01:12+09:00' },
    gfs_seamless: { latitude: 36.75, longitude: 138, elevation: 842, fetchedAt },
  };
  const result = { request, data: { ...fixture, modelMetadata }, fetchedAt, source: 'https://open-meteo.com/' };
  const en = new URL(forecastUrl(origin, 'en', request));
  const md = renderPage(forecastView(result, 'en'), forecastPath, en, 'en', true);
  assert.match(md, /Requested latitude, longitude: 36.7, 137.83/);
  assert.match(md, /Requested elevation: Unspecified/);
  const [shared, daily, jma, gfs] = md.split(/^## /m);
  assert.ok(daily.startsWith('Daily snowfall totals'));
  assert.ok(daily.includes('| Forecast date (JST) | JMA Seamless (cm) | GFS Seamless (cm) |'));
  assert.ok(daily.includes('| 2026-12-22 | -0.02 | — |'));
  assert.doesNotMatch(shared, /Returned grid center|Returned elevation|Retrieved/);
  assert.ok(jma.startsWith('JMA Seamless'));
  assert.ok(
    jma.includes(
      'Returned grid center (latitude, longitude) 36.65, 137.75 · Returned elevation 728 m · Retrieved 2026-12-22 07:01:12 JST',
    ),
  );
  assert.ok(gfs.startsWith('GFS Seamless'));
  assert.ok(
    gfs.includes(
      'Returned grid center (latitude, longitude) 36.75, 138 · Returned elevation 842 m · Retrieved 2026-12-22 06:32:01 JST',
    ),
  );
  assert.ok(md.includes('[Open-Meteo](https://open-meteo.com/)'));
  assert.ok(md.includes('[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)'));
  assert.ok(md.includes('| Forecast time (JST) | 1-hour snowfall (cm) | Snow depth |'));
  assert.ok(md.includes('| 2026-12-22 00:00 | 0 | — |'));
  assert.ok(md.includes('| 2026-12-22 01:00 | — | — |'));
  assert.ok(md.includes('| Forecast time (JST) | 1-hour snowfall (cm) | Snow depth (m) |'));
  assert.ok(md.includes('| 2026-12-22 02:00 | 1.2 | 0.728 |'));
  assert.doesNotMatch(md, /undefined/);

  const ja = new URL(forecastUrl(origin, 'ja', request));
  const html = renderPage(forecastView(result, 'ja'), forecastPath, ja, 'ja', false);
  assert.ok(html.includes('<link rel="canonical" href="' + ja.href.replaceAll('&', '&amp;') + '">'));
  assert.ok(html.includes('<h2>日別降雪量</h2>'));
  assert.ok(html.includes('<time datetime="2026-12-22">2026-12-22</time></th><td>-0.02</td><td>—</td>'));
  assert.ok(
    html.includes(
      '<h2>JMA Seamless</h2><p>応答の格子中心（緯度・経度） 36.65, 137.75 · 応答の標高 728 m · 取得時刻 2026-12-22 07:01:12 JST</p>',
    ),
  );
  assert.ok(
    html.includes(
      '<h2>GFS Seamless</h2><p>応答の格子中心（緯度・経度） 36.75, 138 · 応答の標高 842 m · 取得時刻 2026-12-22 06:32:01 JST</p>',
    ),
  );
  assert.match(html, /<time datetime="2026-12-22T02:00\+09:00">2026-12-22 02:00<\/time>/);
  assert.ok(html.includes('<td>1.2</td><td>0.728</td>'));
  assert.ok(html.includes('1時間降雪量 (cm)'));
  assert.doesNotMatch(html, /気象庁.*観測データを編集・加工|undefined/);
});

test('one model uses unsuffixed fields and keeps a specified elevation of zero', () => {
  const request = parseInput({ ...point, elevation: 0, models: ['ecmwf_ifs'], hourly: ['temperature_2m'] });
  const data = { ...forecastFixture(request, Date.parse(fetchedAt)), modelMetadata: {} };
  data.hourly.temperature_2m[2] = -12.5;
  const page = forecastView({ request, data, source: 'https://open-meteo.com/', fetchedAt }, 'ja');
  const md = renderPage(page, forecastPath, new URL(forecastUrl(origin, 'ja', request)), 'ja', true);
  assert.ok(md.includes('指定標高: 0 m'));
  assert.ok(md.includes('応答の格子中心（緯度・経度）: 36.65, 137.75'));
  assert.ok(md.includes('応答の標高: 0 m'));
  assert.ok(md.includes('取得時刻: 2026-12-22 06:32:01 JST'));
  assert.equal(page.sections[1].paragraphs, undefined);
  assert.ok(md.includes('| 予報対象日（JST） | ECMWF IFS (cm) |'));
  assert.ok(md.includes('| 2026-12-22 | 0 |'));
  assert.ok(md.includes('| 2026-12-23 | 1.23 |'));
  assert.ok(md.includes('## ECMWF IFS'));
  assert.ok(md.includes('気温（地上2 m） (°C)'));
  assert.ok(md.includes('| 2026-12-22 02:00 | -12.5 |'));
});

test('a forecast link with campaign parameters redirects to the same forecast without them', async () => {
  const env = { FORECAST_ENABLED: 'true' };
  const request = parseInput({
    ...point,
    elevation: 1829,
    models: ['jma_seamless', 'ecmwf_ifs'],
    hourly: ['snowfall'],
  });
  const query =
    'latitude=36.7&longitude=137.83&elevation=1829&forecast_days=3&models=jma_seamless,ecmwf_ifs&hourly=snowfall';
  for (const [path, target] of [
    ['/forecast', '/forecast'],
    ['/ja/forecast', '/forecast'],
    ['/en/forecast', '/en/forecast'],
    ['/en/forecast.md', '/en/forecast.md'],
  ]) {
    const response = await app.request(
      origin + path + '?' + query + '&utm_source=chatgpt.com&utm_medium=referral',
      { headers: { Accept: 'text/html' } },
      env,
      ctx,
    );
    assert.equal(response.status, 308);
    const location = new URL(response.headers.get('location')!);
    assert.equal(location.pathname, target);
    assert.deepEqual(forecastQuery(location.searchParams), request);
  }
});

test('disabled or invalid forecast requests never need an upstream request or an observation cache', async () => {
  const url = forecastUrl(origin, 'en', parseInput(point));
  assert.equal((await app.request(url, {}, { FORECAST_ENABLED: 'false' })).status, 404);
  const env = { FORECAST_ENABLED: 'true' };
  const redirected = await app.request(origin + '/ja/forecast.md?latitude=36&longitude=138', {}, env);
  assert.equal(redirected.status, 308);
  assert.equal(redirected.headers.get('location'), origin + '/forecast.md?latitude=36&longitude=138');
  for (const query of [
    '',
    'latitude=&longitude=137',
    'latitude=36&longitude=137&latitude=36',
    'latitude=36&longitude=137&apikey=secret',
    'latitude=36&longitude=137&hourly=invalid',
  ]) {
    const response = await app.request(origin + '/en/forecast.md?' + query, {}, env, ctx);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
    const md = await response.text();
    assert.match(md, /^# Invalid forecast query/);
    assert.doesNotMatch(md, /secret/);
  }
});
