import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { forecastFixture } from '../support/forecast.ts';
import { localWorker } from '../support/local-worker.mjs';

export async function verifyPlaceComparison(origin) {
  const now = Date.parse('2026-12-22T12:00:00+09:00');
  const calls = [];
  let failure = () => undefined;
  const { runtime, db } = await localWorker(
    (request) => {
      const query = new URL(request.url).searchParams;
      const elevation = Number(query.get('elevation'));
      calls.push(elevation);
      const status = failure(elevation);
      if (status) return new Response(null, { status });
      return Response.json(
        forecastFixture(
          {
            models: [query.get('models')],
            hourly: query.get('hourly').split(','),
            forecast_days: Number(query.get('forecast_days')),
            elevation,
          },
          now,
        ),
      );
    },
    undefined,
    { now, upstream: origin, forecastEnabled: true },
  );
  const client = new Client({ name: 'place-comparison', version: '1.0' });
  try {
    let clientIp = '192.0.2.1';
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', origin), {
        fetch(url, init) {
          const headers = new Headers(init.headers);
          headers.set('cf-connecting-ip', clientIp);
          return runtime.dispatchFetch(url.toString(), { ...init, headers });
        },
      }),
    );
    const { tools } = await client.listTools();
    const name = 'compare_places';
    const toolDefinition = tools.find((tool) => tool.name === name);
    assert.ok(toolDefinition?.annotations.readOnlyHint && toolDefinition.annotations.openWorldHint);
    const call = (args) => client.callTool({ name, arguments: args }, { toolDefinition });
    const kagura = { place_id: 'ski-000008' };
    const base = { ...kagura, point: 'base' };
    const mountain = { place_id: 'mountain-000465' };
    const happo = { place_id: 'ski-000360' };
    const resorts = [kagura, { place_id: 'ski-000299' }, { place_id: 'ski-000298' }];
    const mixed = [{ place_id: 'mountain-000319' }, kagura, base, mountain, happo];
    for (const places of [
      [base],
      [...mixed, happo],
      [kagura, { ...kagura, point: 'upper' }],
      [base, { ...mountain, point: 'base' }],
      [base, { place_id: 'ski-999999' }],
    ])
      assert.equal((await call({ places })).isError, true);
    assert.equal((await call({ places: mixed, forecast_days: 7 })).isError, true);
    assert.equal((await call({ places: mixed, include_forecast: false, hourly: ['snowfall'] })).isError, true);
    const onlySnow = await call({ places: mixed, include_forecast: false });
    assert.ok(onlySnow.structuredContent?.places.every((p) => !p.forecast));
    assert.equal(onlySnow.content.length, 2);
    assert.equal(calls.length, 0);

    const window = { from_jst: '2026-12-21T21:00', to_jst: '2026-12-22T09:00' };
    const reading = db.prepare("INSERT INTO hourly_snowfall VALUES (?1,?2,?3,?4,'observed',?2,?2)");
    const publish = db.prepare(
      "INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?1,'test','fixture',?1)",
    );
    await db.batch(
      Array.from({ length: 12 }, (_, i) => {
        const hour = now - (14 - i) * 3600_000;
        return [reading.bind('54841', hour, 1, 0), reading.bind('48141', hour, 2, 1), publish.bind(hour)];
      }).flat(),
    );
    async function compare(places, lang, expectedCalls) {
      const before = calls.length;
      const start = performance.now();
      const result = await call({ places, lang, ...window });
      const elapsedMs = Math.round(performance.now() - start);
      assert.ok(!result.isError, JSON.stringify(result.content));
      const data = result.structuredContent;
      assert.equal(result.content.length, 2);
      assert.deepEqual(JSON.parse(result.content[0].text), data);
      const models = ['jma_seamless', 'ecmwf_ifs', 'gfs_seamless', 'icon_seamless'];
      assert.deepEqual(JSON.parse(result.content[1].text).defaultForecastModels, models);
      assert.equal(calls.length - before, expectedCalls);
      assert.equal(data.places.length, places.length);
      for (const [i, p] of data.places.entries()) {
        assert.equal(p.id, places[i].place_id);
        assert.equal(p.forecast.status, 'ok');
        assert.deepEqual(p.forecast.request.hourly, ['snowfall', 'temperature_2m', 'wind_speed_10m']);
        assert.equal(p.elevation, p.forecast.request.elevation);
        const url = new URL(p.forecast.url);
        assert.equal(url.pathname, lang === 'en' ? '/en/forecast' : '/forecast');
        assert.equal(url.searchParams.get('place_id'), p.id);
        assert.equal(url.searchParams.get('models'), models.join(','));
        assert.equal(url.searchParams.get('point'), p.kind === 'mountain' ? null : p.point);
        assert.equal(p.forecast.data.hourly.time[32], '2026-12-23T08:00');
        assert.deepEqual(p.forecast.data.daily.snowfall_sum_jma_seamless, [-0.02, 1.23]);
        assert.deepEqual(p.forecast.data.hourly.snowfall_ecmwf_ifs.slice(0, 2), [0, null]);
        assert.deepEqual(p.forecast.data.daily.snowfall_sum_gfs_seamless, [null, 1.23]);
        assert.deepEqual(p.forecast.data.daily.snowfall_sum_icon_seamless, [3.89, 1.23]);
      }
      console.log(
        'compare_places fixture',
        JSON.stringify({
          places: places.length,
          expectedCalls,
          elapsedMs,
          bytes: Buffer.byteLength(JSON.stringify(result)),
        }),
      );
      return data;
    }
    const three = await compare(resorts, 'ja', 12);
    assert.deepEqual(
      three.rows.map((r) => r.station.id),
      ['54841'],
    );
    assert.equal(three.totals.rows[0].snowfall.value, 12);
    await compare(resorts, 'en', 0);
    // Give the second cold comparison its own client budget.
    clientIp = '192.0.2.2';
    const five = [mountain, happo, { ...happo, point: 'base' }, base, { place_id: 'mountain-000470' }];
    const fiveResult = await compare(five, 'en', 20);
    assert.deepEqual(
      fiveResult.places.map((p) => p.stationId),
      ['48141', '48141', '48141', '54841', '48141'],
    );
    assert.equal(fiveResult.totals.rows[0].snowfall.quasiNormalCount, 12);
    await compare(five, 'ja', 0);
    const before = calls.length;
    clientIp = '192.0.2.3';
    failure = (elevation) => (elevation === 1829 ? 429 : undefined);
    const temperatures = ['temperature_850hPa', 'temperature_700hPa', 'temperature_500hPa'];
    const hourly = [...temperatures, 'cloud_cover_mid'];
    const partial = await call({
      places: [mountain, happo, base],
      models: ['jma_seamless'],
      hourly,
      radius_km: 1,
      lang: 'en',
    });
    assert.equal(partial.content.length, 3);
    assert.deepEqual(JSON.parse(partial.content[0].text), partial.structuredContent);
    assert.deepEqual(partial.content[1], onlySnow.content[1]);
    assert.match(partial.content[2].text, /THE DAY.*blue skies.*visibility.*snow quality/);
    assert.deepEqual(
      partial.structuredContent.places.map((p) => p.forecast.status),
      ['ok', 'rate_limited', 'skipped'],
    );
    const { forecast } = partial.structuredContent.places[0];
    assert.equal(new URL(forecast.url).searchParams.get('hourly'), hourly.join(','));
    for (const variable of temperatures) {
      assert.equal(forecast.data.hourly_units[variable], '°C');
      assert.deepEqual(forecast.data.hourly[variable].slice(0, 2), [0, null]);
    }
    assert.deepEqual(partial.structuredContent.rows, []);
    assert.equal(calls.length - before, 2);

    const both = await call({ places: [mountain, base], models: ['jma_seamless'], hourly, lang: 'en' });
    assert.ok(both.structuredContent.places.every((p) => p.forecast.status === 'ok'));
    assert.deepEqual(both.content.slice(1), partial.content.slice(1));
    failure = () => 503;
    const failed = await call({ places: [mountain, base], models: ['jma_seamless'], hourly: ['cloud_cover'] });
    assert.ok(failed.structuredContent.places.every((p) => p.forecast.status === 'unavailable'));
    assert.equal(failed.content.length, 2);
  } finally {
    await client.close();
    await runtime.dispose();
  }
}
