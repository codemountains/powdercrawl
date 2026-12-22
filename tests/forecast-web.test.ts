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
  const data = forecastFixture(request, Date.parse(fetchedAt));
  data.hourly.snow_depth_gfs_seamless[2] = 0.728;
  const result = { request, data, fetchedAt, source: 'https://open-meteo.com/' };
  const en = new URL(forecastUrl(origin, 'en', request));
  const md = renderPage(forecastView(result, 'en'), forecastPath, en, 'en', true);
  assert.match(md, /Requested latitude, longitude: 36.7, 137.83/);
  assert.match(md, /Requested elevation: Unspecified/);
  assert.match(md, /Returned grid center \(latitude, longitude\): 36.65, 137.75/);
  assert.match(md, /Returned elevation: 728 m/);
  assert.match(md, /Retrieved: 2026-12-22 06:32:01 JST/);
  assert.ok(md.includes('[Open-Meteo](https://open-meteo.com/)'));
  assert.ok(md.includes('[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)'));
  assert.ok(md.includes('## JMA Seamless'));
  assert.ok(md.includes('| Forecast time (JST) | 1-hour snowfall (cm) | Snow depth |'));
  assert.ok(md.includes('| 2026-12-22 00:00 | 0 | — |'));
  assert.ok(md.includes('| 2026-12-22 01:00 | — | — |'));
  assert.ok(md.includes('## GFS Seamless'));
  assert.ok(md.includes('| Forecast time (JST) | 1-hour snowfall (cm) | Snow depth (m) |'));
  assert.ok(md.includes('| 2026-12-22 02:00 | 1.2 | 0.728 |'));
  assert.doesNotMatch(md, /undefined/);

  const ja = new URL(forecastUrl(origin, 'ja', request));
  const html = renderPage(forecastView(result, 'ja'), forecastPath, ja, 'ja', false);
  assert.ok(html.includes('<link rel="canonical" href="' + ja.href.replaceAll('&', '&amp;') + '">'));
  assert.match(html, /<time datetime="2026-12-22T02:00\+09:00">2026-12-22 02:00<\/time>/);
  assert.ok(html.includes('<td>1.2</td><td>0.728</td>'));
  assert.ok(html.includes('1時間降雪量 (cm)'));
  assert.doesNotMatch(html, /気象庁.*観測データを編集・加工|undefined/);
});

test('one model uses unsuffixed fields and keeps a specified elevation of zero', () => {
  const request = parseInput({ ...point, elevation: 0, models: ['ecmwf_ifs'], hourly: ['temperature_2m'] });
  const data = forecastFixture(request, Date.parse(fetchedAt));
  data.hourly.temperature_2m[2] = -12.5;
  const page = forecastView({ request, data, source: 'https://open-meteo.com/', fetchedAt }, 'ja');
  const md = renderPage(page, forecastPath, new URL(forecastUrl(origin, 'ja', request)), 'ja', true);
  assert.ok(md.includes('指定標高: 0 m'));
  assert.ok(md.includes('## ECMWF IFS'));
  assert.ok(md.includes('気温（地上2 m） (°C)'));
  assert.ok(md.includes('| 2026-12-22 02:00 | -12.5 |'));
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
    const response = await app.request(origin + '/en/forecast.md?' + query, {}, env);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
    const md = await response.text();
    assert.match(md, /^# Invalid forecast query/);
    assert.doesNotMatch(md, /secret/);
  }
});
