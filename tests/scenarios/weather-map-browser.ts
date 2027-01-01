import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import type { Env } from '../../apps/worker/src/env';
import { compactHour } from '../../apps/worker/src/weather-map/schema';
import { openMapViews, origin } from '../support/map-browser';

const hour = 3600_000;
const start = Math.floor(Date.now() / hour) * hour;
const time = (offset: number) => new Date(start + offset * hour).toISOString().replace('.000Z', 'Z');

async function openWeather(t: TestContext) {
  const image = new PNG({ width: 256, height: 256 });
  for (let offset = 0; offset < image.data.length; offset += 4) image.data.set([33, 140, 255, 255], offset);
  const tile = PNG.sync.write(image);
  const analysis = [-1, 0].map((offset) => {
    const validtime = compactHour(time(offset)) + '0000';
    return { basetime: validtime, validtime, elements: ['snowf03h', 'snowf03h_nd'] };
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('targetTimes.json')) return Response.json(analysis);
    if (url.endsWith('data.geojson')) return Response.json({ type: 'FeatureCollection', features: [] });
    assert.match(url, /\/surf\/snowf03h\//);
    return new Response(tile);
  });
  const files = new Map<string, Buffer>();
  const frames = [];
  const values = { snow: 1.5, precipitation: 7, u: 7, v: 1, t850: -7, t700: -13 };
  for (const model of ['icon', 'ifs', 'gfs', 'msm']) {
    for (const offset of [1, 2, 3]) {
      for (const grid of ['surface', 'upper']) {
        const run = time(-3);
        const path = model + '/' + compactHour(run) + '/' + compactHour(time(offset)) + '-' + grid + '.bin';
        const fields =
          grid === 'upper' ? ['t850', 't700'] : [...(model === 'msm' ? [] : ['snow']), 'precipitation', 'u', 'v'];
        const bytes = Float32Array.from(fields.flatMap((f) => Array(16).fill(values[f])));
        files.set('weather-map/v1/' + path, gzipSync(bytes));
        frames.push({
          model,
          run,
          grid,
          path,
          time: time(offset),
          width: 4,
          height: 4,
          step: grid === 'upper' ? 0 : 1,
          fields,
        });
      }
    }
  }
  const env = {
    FORECAST_ENABLED: 'true',
    RAW: {
      async get(key: string) {
        if (key === 'weather-map/v1/index.json') return Response.json({ retrievedAt: time(0), frames });
        const body = files.get(key);
        return body && { body, httpEtag: '"test"' };
      },
    },
    MCP_USAGE: { writeDataPoint() {} },
  } as unknown as Env;
  const views = await openMapViews('show_weather_map', t, env, {
    latitude: 36.7,
    longitude: 137.83,
    lang: 'en',
    temperature: 850,
  });
  await views.page.route('https://cyberjapandata.gsi.go.jp/**', (route) =>
    route.fulfill({ body: tile, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' } }),
  );
  return views;
}

test('web and sandboxed weather maps change units, retain the selected hour and distinguish MSM precipitation', async (t) => {
  const { page, output, errors } = await openWeather(t);
  for (const app of [false, true]) {
    await page.goto(app ? origin + '/host' : output.structuredContent.url);
    const view = app ? page.frameLocator('iframe') : page;
    const ready = view.locator('.weather-map[aria-busy="false"]');
    await ready.waitFor();
    assert.ok(await ready.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    const metric = view.locator('.weather-metric');
    const slider = view.locator('input[name=time]');
    assert.match(await metric.innerText(), /cm/);
    assert.equal(await slider.inputValue(), '24');
    const field = view.locator('.weather-field');
    const coversMap = () =>
      field.evaluate((canvas) => {
        const { width, height } = canvas;
        const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
        let painted = 0;
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 0) painted++;
        return painted > (width * height) / 2;
      });
    assert.ok(await coversMap(), await view.locator('.weather-warning').textContent());
    await slider.press('ArrowRight');
    await metric.filter({ hasText: /mm/ }).waitFor();
    await ready.waitFor();
    assert.ok(await coversMap(), await view.locator('.weather-warning').textContent());
    assert.equal(await slider.inputValue(), '25');
    const choose = view.locator('select[name=model]');
    for (const model of ['ifs', 'gfs', 'msm']) {
      await choose.selectOption(model);
      await ready.waitFor();
      assert.equal(await slider.inputValue(), '25');
      assert.equal(await choose.inputValue(), model);
    }
    const layer = view.locator('select[name=layer]');
    assert.equal(await layer.inputValue(), 'precipitation');
    assert.match(await metric.innerText(), /precipitation/i);
    await choose.selectOption('icon');
    await ready.waitFor();
    assert.equal(await layer.inputValue(), 'snow');
    assert.match(await metric.innerText(), /snow water equivalent/i);
    await layer.selectOption('precipitation');
    await ready.waitFor();
    for (const model of ['msm', 'ifs']) {
      await choose.selectOption(model);
      await ready.waitFor();
      assert.equal(await layer.inputValue(), 'precipitation');
      assert.equal(await slider.inputValue(), '25');
    }
    await view.locator('select[name=temperature]').selectOption('700');
    await view.locator('input[name=wind]').uncheck();
    await view.locator('input[name=relief]').uncheck();
    await view.locator('.weather-latest').click();
    await metric.filter({ hasText: /cm/ }).waitFor();
    assert.equal(await slider.inputValue(), '24');
  }
  assert.deepEqual(errors, []);
});

test('weather playback advances, pauses and clears the field at an unavailable hour', async (t) => {
  const { page, output, errors } = await openWeather(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(output.structuredContent.url);
  const ready = page.locator('.weather-map[aria-busy="false"]');
  await ready.waitFor();
  const slider = page.locator('input[name=time]');
  await page.locator('select[name=speed]').selectOption('2');
  await page.locator('.weather-play').click();
  await page.waitForFunction(() => Number(document.querySelector('input[name=time]').value) > 24);
  await ready.waitFor();
  assert.ok(
    await page.locator('.weather-wind').evaluate((canvas) =>
      canvas
        .getContext('2d')
        .getImageData(0, 0, canvas.width, canvas.height)
        .data.some((v) => v > 0),
    ),
  );
  await page.locator('.weather-play[aria-pressed="true"]').click();
  await slider.press('End');
  await page.locator('.weather-warning').waitFor();
  await ready.waitFor();
  assert.equal(await slider.inputValue(), '72');
  assert.equal(await page.locator('.weather-play').getAttribute('aria-pressed'), 'false');
  assert.ok(
    await page.locator('.weather-wind').evaluate((canvas) =>
      canvas
        .getContext('2d')
        .getImageData(0, 0, canvas.width, canvas.height)
        .data.every((v) => v === 0),
    ),
  );
  assert.deepEqual(errors, []);
});

test('a saved weather map retries an unavailable index and discards expired and cancelled views', async (t) => {
  const { page, output, errors } = await openWeather(t);
  await page.route(
    origin + '/api/weather-map',
    (route) => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }),
    { times: 1 },
  );
  await page.goto(origin + '/host');
  const view = page.frameLocator('iframe');
  await view.getByRole('button', { name: 'Retry' }).click();
  const ready = view.locator('.weather-map[aria-busy="false"]');
  await ready.waitFor();
  const send = (method: string, params: unknown) =>
    page.evaluate(
      ({ method, params }) => {
        document.querySelector('iframe').contentWindow.postMessage({ jsonrpc: '2.0', method, params }, '*');
      },
      { method, params },
    );
  await view.locator('.weather-play').click();
  await send('ui/notifications/tool-result', { structuredContent: { ...output.structuredContent, time: time(-30) } });
  await view.getByText('This time is no longer available.').waitFor();
  assert.equal(await view.locator('.weather-base canvas').count(), 0);
  await view.getByRole('button', { name: 'Show latest' }).click();
  await ready.waitFor();
  assert.equal(await view.locator('input[name=time]').inputValue(), '24');
  assert.equal(await view.locator('.weather-play').getAttribute('aria-pressed'), 'false');
  await send('ui/notifications/tool-cancelled', {});
  await ready.waitFor({ state: 'hidden' });
  assert.equal(await view.locator('.weather-base canvas').count(), 0);
  assert.deepEqual(errors, []);
});
