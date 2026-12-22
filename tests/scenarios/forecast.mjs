import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { forecastFixture } from '../support/forecast.ts';
import { localWorker } from '../support/local-worker.mjs';

// Exercise the public surfaces, shared KV and the private service without using a live forecast.
export async function verifyForecast(origin) {
  const name = 'get_weather_forecast';
  const point = { latitude: 36.701, longitude: 137.83, elevation: 1800 };
  const input = {
    ...point,
    forecast_days: 1,
    models: ['jma_seamless', 'ecmwf_ifs'],
    hourly: ['snowfall', 'snow_depth'],
  };
  const now = Date.parse('2026-12-22T12:00:00+09:00');
  const data = { ...forecastFixture(input, now), generationtime_ms: 0.15, timezone_abbreviation: 'GMT+9' };
  const requests = [];
  async function upstream(request) {
    requests.push(new URL(request.url));
    if (requests.length > 1) return new Response('private upstream details', { status: 503 });
    return Response.json(data);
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
    const toolDefinition = tools.find((tool) => tool.name === name);
    assert.ok(toolDefinition?.annotations.openWorldHint && toolDefinition.annotations.readOnlyHint);
    const call = (args) => client.callTool({ name, arguments: args }, { toolDefinition });
    const result = await call({ ...input, lang: 'en' });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const forecast = result.structuredContent;
    assert.deepEqual(JSON.parse(result.content[0].text), forecast);
    assert.deepEqual(forecast.request, input);
    assert.deepEqual(forecast.data, data);
    assert.equal(forecast.source, 'https://open-meteo.com/');
    assert.equal(forecast.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
    assert.match(forecast.fetchedAt, /\+09:00$/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].origin + requests[0].pathname, 'https://api.open-meteo.com/v1/forecast');
    for (const [k, v] of Object.entries(input)) assert.equal(requests[0].searchParams.get(k), String(v));
    const url = new URL(forecast.url);
    assert.equal(url.pathname, '/en/forecast');
    for (const path of ['/forecast', '/en/forecast.md']) {
      url.pathname = path;
      const page = await runtime.dispatchFetch(url.href);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
      const body = await page.text();
      for (const label of ['Open-Meteo', 'CC BY 4.0', 'JMA Seamless', 'ECMWF IFS', '1800 m', '1.2', '—'])
        assert.ok(body.includes(label), label);
    }
    const again = await call({ ...input, models: [...input.models].reverse() });
    assert.deepEqual(again.structuredContent.data, forecast.data);
    assert.equal(requests.length, 1);
    const calls = () => db.prepare('SELECT day_calls FROM forecast_budget').first('day_calls');
    assert.equal(await calls(), 2);
    for (const args of [
      { ...input, models: ['ecmwf_ifs', 'ecmwf_ifs'] },
      { ...input, latitude: 88 },
      { ...input, apikey: 'unsupported' },
    ]) {
      assert.ok((await call(args)).isError);
    }
    assert.equal(requests.length, 1);
    const failed = await call({ ...point, elevation: 1900 });
    assert.ok(failed.isError);
    assert.doesNotMatch(JSON.stringify(failed.content), /private upstream|36\.701/);
    assert.equal(requests.length, 2);
    assert.equal(await calls(), 6);
    await db.prepare('UPDATE forecast_budget SET month_calls=24800').run();
    url.searchParams.set('elevation', '2000');
    const limited = await runtime.dispatchFetch(url.href);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    assert.equal(requests.length, 2);
    assert.deepEqual((await call(input)).structuredContent.data, forecast.data);
  } finally {
    await client.close();
    await runtime.dispose();
  }
}
