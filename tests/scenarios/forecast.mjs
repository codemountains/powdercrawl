import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { forecastFixture } from '../support/forecast.ts';
import { localWorker } from '../support/local-worker.mjs';

// Exercise the public surfaces, shared KV and the private service without using a live forecast.
export async function verifyForecast(origin) {
  const name = 'get_weather_forecast';
  const point = { latitude: 36.701, longitude: 137.83, elevation: 1800 };
  const temperatures = ['temperature_850hPa', 'temperature_700hPa', 'temperature_500hPa'];
  const cloudValues = { cloud_cover: 0, cloud_cover_low: 100, cloud_cover_mid: null, cloud_cover_high: 47.5 };
  const clouds = Object.keys(cloudValues);
  const input = {
    ...point,
    forecast_days: 1,
    models: ['jma_seamless', 'ecmwf_ifs'],
    hourly: ['snowfall', 'snow_depth', ...temperatures],
  };
  const now = Date.parse('2026-12-22T12:00:00+09:00');
  function fixture(model, elevation, hourly = input.hourly, forecast_days = input.forecast_days) {
    const data = forecastFixture({ ...input, models: [model], elevation, hourly, forecast_days }, now);
    for (const [variable, value] of Object.entries(cloudValues)) data.hourly[variable]?.fill(value);
    if (model === 'ecmwf_ifs') {
      data.latitude = 36.73;
      data.longitude = 137.91;
      if (data.hourly.snowfall) data.hourly.snowfall[2] = 3.25;
    }
    if (model === 'jma_seamless' && data.hourly.temperature_850hPa) {
      data.hourly.temperature_850hPa[2] = -9;
      data.hourly.temperature_700hPa[2] = -18;
      data.hourly.temperature_500hPa[2] = -36;
    }
    return { ...data, generationtime_ms: 0.15, timezone_abbreviation: 'GMT+9' };
  }
  const requests = [];
  const second = Promise.withResolvers();
  let failIcon = true;
  async function upstream(request) {
    const url = new URL(request.url);
    requests.push(url);
    // The first pair must reach the provider before either response is needed.
    if (requests.length === 2) second.resolve();
    if (requests.length === 1) {
      await Promise.race([second.promise, delay(4000, undefined, { ref: false })]);
      assert.equal(requests.length, 2);
    }
    const model = url.searchParams.get('models');
    if (model === 'icon_seamless' && failIcon) {
      failIcon = false;
      return new Response('private upstream details', { status: 503 });
    }
    const query = url.searchParams;
    return Response.json(
      fixture(
        model,
        Number(query.get('elevation')),
        query.get('hourly').split(','),
        Number(query.get('forecast_days')),
      ),
    );
  }
  const { runtime, db } = await localWorker(upstream, undefined, { now, upstream: origin, forecastEnabled: true });
  const client = new Client({ name: 'powdercrawl-forecast', version: '1.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', origin), {
        fetch: (url, init) => runtime.dispatchFetch(url.toString(), init),
      }),
    );
    const { tools } = await client.listTools();
    for (const toolName of [name, 'compare_places']) {
      const { description, inputSchema } = tools.find((tool) => tool.name === toolName);
      for (const variable of [...temperatures, ...clouds])
        assert.ok(inputSchema.properties.hourly.items.enum.includes(variable));
      assert.match(description, /THE DAY/);
      for (const variable of clouds) assert.ok(description.includes(variable));
      assert.match(description, /surrounding area/);
      assert.match(description, /official JMA forecast/);
      assert.match(description, /Do not blend models, adjust values using observations or fill gaps/);
    }
    const toolDefinition = tools.find((tool) => tool.name === name);
    assert.ok(toolDefinition?.annotations.openWorldHint && toolDefinition.annotations.readOnlyHint);
    const call = (args) => client.callTool({ name, arguments: args }, { toolDefinition });
    const calls = () => db.prepare('SELECT day_calls FROM forecast_budget').first('day_calls');
    const modelsSince = (index) =>
      requests
        .slice(index)
        .map((url) => url.searchParams.get('models'))
        .sort();
    const result = await call({ ...input, lang: 'en' });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const forecast = result.structuredContent;
    assert.equal(result.content.length, 2);
    assert.deepEqual(JSON.parse(result.content[0].text), forecast);
    const notice = JSON.parse(result.content[1].text);
    assert.deepEqual(notice.addedForecastHourly, [...temperatures, ...clouds]);
    const updates = notice.addedOutputs[name];
    assert.ok(updates.includes('data.daily') && updates.includes('data.daily_units'));
    assert.deepEqual(forecast.request, input);
    const { modelMetadata } = forecast.data;
    assert.deepEqual(Object.keys(modelMetadata).sort(), input.models.toSorted());
    assert.equal(forecast.data.latitude, 36.65);
    assert.equal(forecast.data.longitude, 137.75);
    assert.equal(forecast.data.elevation, point.elevation);
    assert.ok(!Object.hasOwn(forecast.data, 'generationtime_ms'));
    for (const model of input.models) {
      const data = fixture(model, point.elevation);
      const { fetchedAt, ...grid } = modelMetadata[model];
      assert.match(fetchedAt, /\+09:00$/);
      assert.deepEqual(grid, { latitude: data.latitude, longitude: data.longitude, elevation: data.elevation });
      assert.deepEqual(forecast.data.hourly.time, data.hourly.time);
      assert.deepEqual(forecast.data.daily.time, data.daily.time);
      assert.deepEqual(forecast.data.daily['snowfall_sum_' + model], data.daily.snowfall_sum);
      assert.equal(forecast.data.daily_units['snowfall_sum_' + model], 'cm');
      for (const variable of input.hourly) {
        const key = variable + '_' + model;
        assert.deepEqual(forecast.data.hourly[key], data.hourly[variable]);
        assert.equal(forecast.data.hourly_units[key], data.hourly_units[variable]);
      }
    }
    assert.equal(
      forecast.fetchedAt,
      Object.values(modelMetadata)
        .map((entry) => entry.fetchedAt)
        .sort()[0],
    );
    assert.equal(forecast.source, 'https://open-meteo.com/');
    assert.equal(forecast.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
    assert.match(forecast.fetchedAt, /\+09:00$/);
    assert.deepEqual(modelsSince(0), input.models.toSorted());
    for (const request of requests) {
      assert.equal(request.origin + request.pathname, 'https://api.open-meteo.com/v1/forecast');
      assert.equal(request.searchParams.get('daily'), 'snowfall_sum');
      for (const [k, v] of Object.entries(input)) {
        if (k !== 'models') assert.equal(request.searchParams.get(k), String(v));
      }
    }
    assert.equal(await calls(), 2);
    const url = new URL(forecast.url);
    assert.equal(url.pathname, '/en/forecast');
    assert.equal(url.searchParams.get('hourly'), input.hourly.join(','));
    for (const path of ['/forecast', '/en/forecast.md']) {
      url.pathname = path;
      const page = await runtime.dispatchFetch(url.href);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
      const body = await page.text();
      assert.ok(body.includes(path.endsWith('.md') ? '| 2026-12-22 | -0.02 | 0 |' : '<td>-0.02</td><td>0</td>'));
      for (const label of [
        'Open-Meteo',
        'CC BY 4.0',
        'JMA Seamless',
        'ECMWF IFS',
        '1800 m',
        '36.65',
        '137.75',
        '36.73',
        '137.91',
        '1.2',
        '3.25',
        '—',
      ])
        assert.ok(body.includes(label), label);
    }
    const again = await call({ ...input, models: [...input.models].reverse() });
    assert.deepEqual(again.structuredContent.data, forecast.data);
    const single = (await call({ ...input, models: ['ecmwf_ifs'] })).structuredContent;
    assert.deepEqual(single.data, {
      ...fixture('ecmwf_ifs', point.elevation),
      modelMetadata: { ecmwf_ifs: modelMetadata.ecmwf_ifs },
    });
    assert.equal(single.fetchedAt, modelMetadata.ecmwf_ifs.fetchedAt);
    assert.equal(requests.length, 2);
    assert.equal(await calls(), 2);
    const extended = { ...input, models: [...input.models, 'gfs_seamless'] };
    // Crawlers can read a complete MCP result, but cannot trigger a fetch for a missing model.
    const crawler = { headers: { 'User-Agent': 'meta-webindexer/1.1' } };
    const cached = await runtime.dispatchFetch(forecast.url, crawler);
    assert.equal(cached.status, 200);
    assert.ok((await cached.text()).includes('ECMWF IFS'));
    const partial = new URL(forecast.url);
    partial.searchParams.set('models', extended.models.join(','));
    for (const path of ['/forecast', '/en/forecast.md']) {
      partial.pathname = path;
      const blocked = await runtime.dispatchFetch(partial.href, crawler);
      assert.equal(blocked.status, 403);
      assert.equal(blocked.headers.get('retry-after'), null);
      assert.equal(blocked.headers.get('cache-control'), 'no-store');
      assert.equal(blocked.headers.get('referrer-policy'), 'no-referrer');
      assert.match(await blocked.text(), path.endsWith('.md') ? /^# Forecast access for crawlers/ : /自動クローラー/);
    }
    assert.equal(requests.length, 2);
    assert.equal(await calls(), 2);
    const added = (await call(extended)).structuredContent;
    assert.deepEqual(added.data.modelMetadata.jma_seamless, modelMetadata.jma_seamless);
    assert.deepEqual(added.data.modelMetadata.ecmwf_ifs, modelMetadata.ecmwf_ifs);
    assert.deepEqual(added.data.hourly.snowfall_gfs_seamless, fixture('gfs_seamless', point.elevation).hourly.snowfall);
    assert.deepEqual(modelsSince(2), ['gfs_seamless']);
    assert.equal(await calls(), 3);
    for (const args of [
      { ...input, models: ['ecmwf_ifs', 'ecmwf_ifs'] },
      { ...input, latitude: 88 },
      { ...input, apikey: 'unsupported' },
      { ...input, place_id: 'ski-000008' },
      { place_id: 'ski-000008', elevation: 0 },
      { place_id: 'ski-999999' },
      { place_id: 'mountain-000465', point: 'upper' },
      { ...input, point: 'base' },
      { latitude: point.latitude },
      {},
    ]) {
      assert.ok((await call(args)).isError);
    }
    assert.equal(requests.length, 3);
    // At a different elevation the first attempt charges all four. Only the failed model needs a retry.
    const other = {
      ...extended,
      elevation: 1900,
      models: [...extended.models, 'icon_seamless'],
      hourly: [...input.hourly, ...clouds],
    };
    const failed = await call(other);
    assert.ok(failed.isError);
    assert.equal(failed.structuredContent, undefined);
    assert.doesNotMatch(JSON.stringify(failed.content), /private upstream|36\.701|THE DAY/);
    assert.deepEqual(modelsSince(3), other.models.toSorted());
    assert.equal(await calls(), 7);
    const retry = await call(other);
    assert.ok(!retry.isError, JSON.stringify(retry.content));
    assert.equal(retry.content.length, 3);
    assert.deepEqual(JSON.parse(retry.content[0].text), retry.structuredContent);
    assert.deepEqual(retry.content[1], result.content[1]);
    assert.equal(retry.content[2].type, 'text');
    assert.match(retry.content[2].text, /THE DAY（ザ・デイ）.*青空.*視程.*雪質/);
    assert.deepEqual(Object.keys(retry.structuredContent.data.modelMetadata).sort(), other.models.toSorted());
    assert.deepEqual(retry.structuredContent.data.daily, {
      time: ['2026-12-22'],
      snowfall_sum_jma_seamless: [-0.02],
      snowfall_sum_ecmwf_ifs: [0],
      snowfall_sum_gfs_seamless: [null],
      snowfall_sum_icon_seamless: [3.89],
    });
    const citation = new URL(retry.structuredContent.url);
    assert.equal(citation.searchParams.get('hourly'), other.hourly.join(','));
    assert.equal(citation.searchParams.get('models'), other.models.join(','));
    for (const model of other.models) {
      for (const [variable, value] of Object.entries(cloudValues)) {
        const key = variable + '_' + model;
        assert.equal(retry.structuredContent.data.hourly_units[key], '%');
        assert.equal(retry.structuredContent.data.hourly[key][0], value);
      }
    }
    const comparison = await runtime.dispatchFetch(citation.href);
    assert.equal(comparison.status, 200);
    const html = await comparison.text();
    assert.ok(html.includes('<td>-0.02</td><td>0</td><td>—</td><td>3.89</td>'));
    assert.ok(html.includes('<td>0</td><td>100</td><td>—</td><td>47.5</td>'));
    citation.pathname += '.md';
    assert.ok((await (await runtime.dispatchFetch(citation.href)).text()).includes('| 0 | 100 | — | 47.5 |'));
    assert.deepEqual(modelsSince(7), ['icon_seamless']);
    assert.equal(await calls(), 8);

    // One selected place, even with no nearby station, can still link to a forecast.
    const base = 'place_id=ski-000008&point=base';
    const nearby = await runtime.dispatchFetch(origin + '/en/observations/nearby-snow.md?' + base + '&radius_km=1');
    const markdown = await nearby.text();
    assert.ok(markdown.includes('No stations in range'));
    assert.ok(
      markdown.includes('View nearby forecasts by model (Open-Meteo)](' + origin + '/en/forecast?' + base + ')'),
    );
    assert.ok(markdown.includes(origin + '/en/forecast?' + base + '&hourly=' + temperatures.join('%2C')));
    const mountain = await runtime.dispatchFetch(origin + '/observations/nearby-snow?place_id=mountain-000465');
    assert.ok((await mountain.text()).includes('href="' + origin + '/forecast?place_id=mountain-000465"'));
    const candidates = await runtime.dispatchFetch(origin + '/observations/nearby-snow.md?q=八方尾根');
    assert.ok(!(await candidates.text()).includes('/forecast?'));
    assert.equal(requests.length, 8);

    const args = {
      place_id: 'ski-000008',
      point: 'base',
      models: input.models,
      hourly: input.hourly,
      forecast_days: 1,
    };
    const named = (await call({ ...args, lang: 'en' })).structuredContent;
    const coordinates = { ...input, latitude: 36.893111, longitude: 138.77504, elevation: 627 };
    assert.deepEqual(named.request, coordinates);
    assert.equal(named.place.name, 'かぐらスキー場');
    assert.equal(named.place.point, 'base');
    assert.ok(named.placeSources.ski_resort.endsWith('data/ski-resorts/LICENSE'));
    assert.ok(named.url.startsWith(origin + '/en/forecast?' + base + '&'));
    for (const { searchParams } of requests.slice(8)) {
      for (const key of ['latitude', 'longitude', 'elevation'])
        assert.equal(searchParams.get(key), String(coordinates[key]));
      for (const key of ['place_id', 'point', 'lang', 'name']) assert.ok(!searchParams.has(key));
    }
    const byCoordinates = (await call(coordinates)).structuredContent;
    assert.deepEqual(byCoordinates.data, named.data);
    assert.ok(!byCoordinates.place && !byCoordinates.placeSources && !byCoordinates.url.includes('place_id'));
    const japanese = (await call(args)).structuredContent;
    assert.deepEqual(japanese.data, named.data);
    assert.notEqual(japanese.place.location, named.place.location);
    for (const [href, expected] of [
      [named.url, 'Base'],
      [japanese.url.replace('/forecast?', '/forecast.md?'), '山麓'],
    ]) {
      const page = await runtime.dispatchFetch(href);
      assert.equal(page.status, 200);
      const body = await page.text();
      for (const value of ['かぐらスキー場', expected, '627 m', named.placeSources.ski_resort, '3.25'])
        assert.ok(body.includes(value), value);
    }
    assert.equal(requests.length, 10);
    assert.equal(await calls(), 10);

    // Each field alone triggers the same glossary, even for a uniformly clear, overcast or missing series.
    for (const [variable, value] of Object.entries(cloudValues)) {
      const one = await call({ ...input, hourly: [variable], models: ['jma_seamless'] });
      assert.deepEqual(one.structuredContent.data.hourly[variable], Array(24).fill(value));
      assert.deepEqual(one.content.slice(1), retry.content.slice(1));
    }
    const defaults = await call(point);
    assert.equal(defaults.content.length, 2);
    assert.equal(defaults.structuredContent.request.hourly.length, 10);
    assert.equal(defaults.structuredContent.request.forecast_days, 3);
    assert.deepEqual(defaults.structuredContent.request.models, other.models);
    await db.prepare('UPDATE forecast_budget SET month_calls=24800').run();
    url.searchParams.set('elevation', '2000');
    const limited = await runtime.dispatchFetch(url.href);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    assert.deepEqual((await call(input)).structuredContent.data, forecast.data);
    assert.equal(requests.length, 18);
    assert.equal(await calls(), 18.4);
  } finally {
    await client.close();
    await runtime.dispose();
  }
}
