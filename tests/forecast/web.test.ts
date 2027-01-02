import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePlace } from '@powdercrawl/snow-data/query';
import { forecastAtPlace } from '../../apps/worker/src/forecast/location';
import { parseInput } from '../../apps/worker/src/forecast/provider';
import { createWebApp } from '../../apps/worker/src/web';
import { forecastPath, forecastUrl } from '../../apps/worker/src/web/model';
import { forecastQuery, forecastView } from '../../apps/worker/src/web/pages/forecast';
import { renderPage } from '../../apps/worker/src/web/render/page';
import { routeName } from '../../apps/worker/src/web/route-name';
import { forecastFixture } from '../support/forecast';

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
      assert.deepEqual(forecastQuery(url.searchParams, lang), { input: request });
    }
  }
});

test('place forecasts resolve only the selected catalog point and cite the same selection', () => {
  for (const [id, point, latitude, longitude, elevation, label] of [
    ['ski-000008', undefined, 36.857047, 138.714361, 1837, 'upper'],
    ['ski-000008', 'upper', 36.857047, 138.714361, 1837, 'upper'],
    ['ski-000008', 'base', 36.893111, 138.77504, 627, 'base'],
    ['mountain-000465', undefined, 36.75851, 137.758555, 2932, 'summit'],
    ['mountain-009308', undefined, 36.696231, 137.789956, 2003, 'representative'],
  ] as const) {
    for (const lang of ['ja', 'en'] as const) {
      const query = new URLSearchParams({ place_id: id, hourly: 'snowfall,temperature_2m', forecast_days: '2' });
      if (point) query.set('point', point);
      const { input, place } = forecastQuery(query, lang);
      assert.equal(place?.point, label);
      assert.equal(place?.estimated, label === 'representative');
      assert.deepEqual(
        input,
        parseInput({ latitude, longitude, elevation, forecast_days: 2, hourly: ['snowfall', 'temperature_2m'] }),
      );
      const url = new URL(forecastUrl(origin, lang, input, place));
      assert.equal(url.searchParams.get('point'), id.startsWith('ski-') ? label : null);
      assert.equal(url.searchParams.get('place_id'), id);
      assert.deepEqual(forecastQuery(url.searchParams, lang), { input, place });
    }
  }
});

test('forecast pages distinguish the search point from the surrounding model forecast', () => {
  for (const lang of ['ja', 'en'] as const) {
    const place = resolvePlace('ski-000008', lang, 'base');
    const request = forecastAtPlace(place, { models: ['ecmwf_ifs'] });
    const data = { ...forecastFixture(request, Date.parse(fetchedAt)), modelMetadata: {} };
    const page = forecastView({ request, data, source: 'https://open-meteo.com/', fetchedAt }, lang, place);
    assert.equal(page.title, lang === 'ja' ? place.name + '周辺のモデル別予報' : 'Model forecasts near ' + place.name);
    for (const markdown of [true, false]) {
      const body = renderPage(page, forecastPath, new URL(forecastUrl(origin, lang, request, place)), lang, markdown);
      const notice = lang === 'ja' ? '独自の予報や補正を行いません' : 'does not produce or adjust forecasts';
      const lastRow = body.lastIndexOf(data.hourly.time.at(-1)!.replace('T', ' '));
      assert.ok(lastRow >= 0 && body.indexOf(notice) > lastRow);
      for (const text of lang === 'ja'
        ? ['検索に使った地点', '山麓', 'Open-Meteo', '大きな誤差']
        : ['Search point', 'Base', 'as supplied by Open-Meteo', 'errors can be large'])
        assert.ok(body.includes(text), text);
    }
  }
});

test('a missing catalog elevation selects provider terrain while sea level is explicit', () => {
  for (const elevation of [null, 0]) {
    const place = { ...resolvePlace('mountain-009308', 'en'), elevation };
    const request = forecastAtPlace(place, { models: ['ecmwf_ifs'] });
    assert.equal(Object.hasOwn(request, 'elevation'), elevation !== null);
    assert.equal(request.elevation, elevation ?? undefined);
    const data = { ...forecastFixture(request, Date.parse(fetchedAt)), modelMetadata: {} };
    const page = forecastView({ request, data, source: 'https://open-meteo.com/', fetchedAt }, 'en', place);
    const md = renderPage(page, forecastPath, new URL(forecastUrl(origin, 'en', request, place)), 'en', true);
    assert.ok(md.includes('Representative point (estimated)'));
    assert.ok(
      md.includes('Requested elevation: ' + (elevation === null ? 'Using Open-Meteo terrain elevation' : '0 m')),
    );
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
  assert.doesNotMatch(md, /undefined|pressure level/);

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
  assert.doesNotMatch(html, /気象庁.*観測データを編集・加工|undefined|気圧面/);
});

test('cloud cover citations keep the model, layers and percentages in both languages and formats', () => {
  const request = parseInput({
    ...point,
    models: ['icon_seamless'],
    hourly: ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high'],
  });
  const data = { ...forecastFixture(request, Date.parse(fetchedAt)), modelMetadata: {} };
  data.hourly.cloud_cover[0] = 100;
  data.hourly.cloud_cover_low[0] = 0;
  data.hourly.cloud_cover_high[0] = 75.5;
  for (const lang of ['ja', 'en'] as const) {
    const url = new URL(forecastUrl(origin, lang, request));
    assert.deepEqual(forecastQuery(url.searchParams, lang), { input: request });
    const page = forecastView({ request, data, fetchedAt, source: 'https://open-meteo.com/' }, lang);
    const html = renderPage(page, forecastPath, url, lang, false);
    const md = renderPage(page, forecastPath, url, lang, true);
    const labels =
      lang === 'ja'
        ? ['総雲量', '下層雲量', '中層雲量', '上層雲量']
        : ['Total cloud cover', 'Low cloud cover', 'Mid-level cloud cover', 'High cloud cover'];
    for (const label of labels) {
      assert.ok(html.includes(`<th scope="col">${label} (%)</th>`));
      assert.ok(md.includes(`| ${label} (%) |`));
    }
    assert.ok(html.includes('2026-12-22 00:00</time></th><td>100</td><td>0</td><td>—</td><td>75.5</td>'));
    assert.ok(md.includes('| 2026-12-22 00:00 | 100 | 0 | — | 75.5 |'));
  }
});

test('pressure-only links lead with hourly temperatures and keep the daily totals accessible', () => {
  const request = parseInput({
    ...point,
    models: ['jma_seamless'],
    hourly: ['temperature_850hPa', 'temperature_700hPa', 'temperature_500hPa'],
  });
  const data = { ...forecastFixture(request, Date.parse(fetchedAt)), modelMetadata: {} };
  const result = { request, data, fetchedAt, source: 'https://open-meteo.com/' };
  for (const lang of ['ja', 'en'] as const) {
    const page = forecastView(result, lang);
    assert.match(page.title, lang === 'ja' ? /上空の気温予報/ : /Upper-air temperature forecasts/);
    assert.deepEqual(
      page.dataView?.navigation?.map((item) => item.href),
      ['#jma_seamless', '#daily'],
    );
    assert.equal(page.sections[0].id, 'jma_seamless');
    assert.deepEqual(page.sections[0].table?.headers.slice(1), ['850 hPa (°C)', '700 hPa (°C)', '500 hPa (°C)']);
    assert.equal(page.sections[1].id, 'daily');
  }
});

test('hourly tables distinguish surface and pressure-level temperatures for each model', () => {
  const request = parseInput({
    ...point,
    models: ['jma_seamless', 'ecmwf_ifs', 'gfs_seamless'],
    hourly: ['temperature_2m', 'temperature_850hPa', 'temperature_700hPa', 'temperature_500hPa'],
    forecast_days: 1,
  });
  const data = { ...forecastFixture(request, Date.parse(fetchedAt)), modelMetadata: {} };
  data.hourly.temperature_850hPa_jma_seamless[0] = -6.5;
  data.hourly.temperature_700hPa_jma_seamless[0] = null;
  data.hourly.temperature_500hPa_jma_seamless[0] = -33;
  data.hourly.temperature_850hPa_gfs_seamless[0] = -7;
  data.hourly.temperature_700hPa_gfs_seamless[0] = -18;
  data.hourly.temperature_500hPa_gfs_seamless[0] = -36;
  const result = { request, data, fetchedAt, source: 'https://open-meteo.com/' };
  const en = new URL(forecastUrl(origin, 'en', request));
  assert.deepEqual(forecastQuery(en.searchParams, 'en'), { input: request });
  const md = renderPage(forecastView(result, 'en'), forecastPath, en, 'en', true);
  assert.ok(md.includes('same pressure level in each model'));
  const [, daily, jma, ecmwf, gfs] = md.split(/^## /m);
  assert.ok(daily.includes('| 2026-12-22 | -0.02 | 0 | — |'));
  assert.ok(jma.includes('| 2026-12-22 00:00 | 0 | -6.5 | — | -33 |'));
  assert.ok(ecmwf.includes('| 2026-12-22 00:00 | 0 | — | — | — |'));
  assert.doesNotMatch(ecmwf, /undefined/);
  assert.ok(gfs.includes('| 2026-12-22 00:00 | 0 | -7 | -18 | -36 |'));
  const ja = new URL(forecastUrl(origin, 'ja', request));
  const html = renderPage(forecastView(result, 'ja'), forecastPath, ja, 'ja', false);
  assert.ok(html.includes('気圧面の高度は場所や時刻によって変わります'));
  for (const pressure of [850, 700, 500]) {
    assert.ok(md.includes('Air temperature at ' + pressure + ' hPa (°C)'));
    assert.ok(html.includes('気温（' + pressure + ' hPa） (°C)'));
  }
  assert.ok(html.includes('<td>0</td><td>-6.5</td><td>—</td><td>-33</td>'));
});

test('one model uses unsuffixed fields and keeps a specified elevation of zero', () => {
  const request = parseInput({
    ...point,
    elevation: 0,
    models: ['icon_seamless'],
    hourly: ['temperature_2m', 'temperature_850hPa'],
  });
  const data = { ...forecastFixture(request, Date.parse(fetchedAt)), modelMetadata: {} };
  data.hourly.temperature_2m[2] = -12.5;
  data.hourly.temperature_850hPa[2] = -16;
  const page = forecastView({ request, data, source: 'https://open-meteo.com/', fetchedAt }, 'ja');
  const md = renderPage(page, forecastPath, new URL(forecastUrl(origin, 'ja', request)), 'ja', true);
  assert.ok(md.includes('指定標高: 0 m'));
  assert.ok(md.includes('応答の格子中心（緯度・経度）: 36.65, 137.75'));
  assert.ok(md.includes('応答の標高: 0 m'));
  assert.ok(md.includes('取得時刻: 2026-12-22 06:32:01 JST'));
  assert.equal(page.sections[1].paragraphs, undefined);
  assert.ok(md.includes('| 予報対象日（JST） | ICON Seamless (cm) |'));
  assert.ok(md.includes('| 2026-12-22 | 3.89 |'));
  assert.ok(md.includes('| 2026-12-23 | 1.23 |'));
  assert.ok(md.includes('## ICON Seamless'));
  assert.ok(md.includes('| 気温（地上2 m） (°C) | 気温（850 hPa） (°C) |'));
  assert.ok(md.includes('| 2026-12-22 02:00 | -12.5 | -16 |'));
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
    assert.deepEqual(forecastQuery(location.searchParams, 'ja'), { input: request });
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
    'q=白馬&latitude=36',
    'q=白馬&q=山',
    'latitude=&longitude=137',
    'latitude=36&longitude=137&latitude=36',
    'latitude=36&longitude=137&apikey=secret',
    'latitude=36&longitude=137&hourly=invalid',
    'latitude=36',
    'latitude=36&longitude=137&point=base',
    'place_id=',
    'place_id=ski-999999',
    'place_id=ski-000008&latitude=36',
    'place_id=ski-000008&longitude=137',
    'place_id=ski-000008&elevation=0',
    'place_id=ski-000008&place_id=ski-000008',
    'place_id=ski-000008&point=base&point=upper',
    'place_id=ski-000008&point=summit',
    'place_id=mountain-000465&point=base',
    'point=upper',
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

test('point forecast navigation searches the catalog before requesting a forecast', async () => {
  for (const prefix of ['', '/en']) {
    const url = origin + prefix + '/forecast';
    const read = async (suffix: string) => app.request(url + suffix, {}, { FORECAST_ENABLED: 'true' }, ctx);
    const start = await read('');
    assert.equal(start.status, 200);
    assert.ok((await start.text()).includes('action="' + prefix + '/forecast"'));
    const html = await (await read('?q=白馬岳')).text();
    assert.ok(html.includes(url + '?place_id=mountain-000465'));
    const md = await (await read('.md?q=白馬岳')).text();
    assert.ok(md.includes(url + '?place_id=mountain-000465'));
  }
});
