import assert from 'node:assert/strict';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import type { Env } from '../../apps/worker/src/env';
import { createMcpApp } from '../../apps/worker/src/mcp';
import { createWebApp } from '../../apps/worker/src/web';

const origin = 'https://powder.example';
const dates = ['2026-12-26', '2026-12-25'];
const days = dates.map((date) => ({ date, retrievedAt: date + 'T23:00:00Z', tiles: { h29v05: 'test.h5' } }));
const args = { latitude: 36.7, longitude: 137.83, lang: 'en' };

const palette = { water: '041427', clear: '2c4e40', today: 'ffffff', earlier: '0b9de2', missing: '716e70' };
const rgba = (rgb: string) => Buffer.from(rgb + 'ff', 'hex');

// Match convert.py's 4-bit indexed tiles, with one or more classes in repeating vertical bands.
function indexedTile(...indices: number[]) {
  function chunk(type: string, bytes: Buffer) {
    const data = Buffer.concat([Buffer.alloc(4), Buffer.from(type), bytes, Buffer.alloc(4)]);
    data.writeUInt32BE(bytes.length);
    data.writeUInt32BE(crc32(data.subarray(4, -4)), data.length - 4);
    return data;
  }
  const row = Buffer.alloc(257); // One filter byte, then two pixels of the same class per byte.
  for (let x = 0; x < 256; x++) row[x + 1] = indices[x % indices.length] * 0x11;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000200000002000403000000', 'hex')),
    chunk('PLTE', Buffer.from('000000c6dfebf6f5ec0076c07cb5f5acb2b5', 'hex')),
    chunk('tRNS', Buffer.from([0])),
    chunk('IDAT', deflateSync(Buffer.alloc(512 * row.length, row))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const snow = indexedTile(4);
const land = indexedTile(2);
const env = {
  RAW: {
    async get(key: string) {
      if (key.endsWith('index.json')) return Response.json({ days });
      const latest = key.includes(dates[0]);
      if (key.endsWith('.bin')) return new Response(Uint8Array.from(latest ? [46, 2] : [0, 0]));
      return { body: latest ? snow : land, httpEtag: '"test"' };
    },
  },
  MCP_USAGE: { writeDataPoint() {} },
} as unknown as Env;

async function openViews(t: TestContext, env: Env, selection: Record<string, unknown>, width = 350) {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const web = createWebApp();
  const mcp = createMcpApp();
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      fetch: (url, init) => mcp.request(String(url), init, env, ctx),
    }),
  );
  const tool = (await client.listTools()).tools.find((item) => item.name === 'show_snow_cover');
  const resource = await client.readResource({ uri: tool._meta.ui.resourceUri });
  const call = (params: Record<string, unknown>) =>
    client.callTool({ name: tool.name, arguments: params }, { toolDefinition: tool });
  const output = await call(selection);
  assert.ok(!output.isError);
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/frame')
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: resource.contents[0].text });
    if (url.pathname === '/host')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<script>
      addEventListener('message', ({source, data}) => {
        const send = message => source.postMessage({jsonrpc: '2.0', ...message}, '*');
        if (data.method === 'ui/initialize') send({id:data.id,result:{protocolVersion:'2026-01-26',hostCapabilities:{openLinks:{}}}});
        if (data.method === 'ui/notifications/initialized') send({method:'ui/notifications/tool-result',params:${JSON.stringify(output)}});
        if (data.method === 'ui/open-link') {
          document.querySelector('output').textContent = data.params.url;
          send({id: data.id, result: {}});
        }
      });
      </script><iframe sandbox="allow-scripts" style="width:${width}px;height:800px;border:0" src="/frame"></iframe><output></output>`,
      });
    if (
      /^\/(?:viirs\/(?:maplibre\/)?|fonts\/|clients\/)?[\w.-]+\.(?:css|m?js|woff2|json|svg|png|ico)$/.test(url.pathname)
    ) {
      return route.fulfill({
        path: 'apps/worker/public' + url.pathname,
        headers: { 'access-control-allow-origin': '*' },
      });
    }
    const response = await web.request(url.href, {}, env, ctx);
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  return { page, output, errors, call, web };
}

test('a replayed MCP result checks publication dates before drawing and retains the selected point', async (t) => {
  let published = days;
  const changing = {
    ...env,
    RAW: {
      get: async (key: string) => (key.endsWith('index.json') ? Response.json({ days: published }) : env.RAW.get(key)),
    },
  } as unknown as Env;
  const { page, errors } = await openViews(t, changing, { ...args, date: dates[1] });
  const tiles: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(origin + '/api/snow-cover/')) tiles.push(r.url());
  });
  published = [days[0]];
  await page.goto(origin + '/host');
  const view = page.frameLocator('iframe');
  await view.getByText(/2026-12-25 .*no longer available/).waitFor();
  assert.equal(await view.locator('canvas').count(), 0);
  assert.deepEqual(tiles, []);
  await view.getByRole('button', { name: 'Show latest date' }).click();
  await view.locator('.viirs-map[aria-busy="false"]').waitFor();
  assert.deepEqual(await view.locator('.viirs-tools option').allTextContents(), [dates[0]]);
  assert.match(await view.locator('.viirs-result').innerText(), /36.70000°N, 137.83000°E .*NDSI 46/);
  assert.ok(tiles.length && tiles.every((url) => url.includes(dates[0])));
  assert.equal(
    await view.locator('footer a').getAttribute('href'),
    origin + '/en/snow-cover?date=2026-12-26&latitude=36.7&longitude=137.83',
  );

  // A saved date that is still available stays selected, with the current list of choices.
  published = [{ ...days[0], date: '2026-12-27' }, ...days];
  await page.reload();
  await view.locator('.viirs-map[aria-busy="false"]').waitFor();
  assert.deepEqual(await view.locator('.viirs-tools option').allTextContents(), ['2026-12-27', ...dates]);
  assert.equal(await view.locator('.viirs-tools select').inputValue(), dates[1]);
  assert.match(await view.locator('.viirs-result').innerText(), /NDSI 0/);
  assert.deepEqual(errors, []);
});

test('the MCP App retries a failed publication check and clears the map on invalid tool results', async (t) => {
  const { page, output, errors } = await openViews(t, env, args);
  await page.route(
    '**/api/snow-cover?*',
    (route) =>
      route.fulfill({
        status: 503,
        headers: { 'access-control-allow-origin': '*' },
        json: { error: 'Unavailable' },
      }),
    { times: 1 },
  );
  await page.goto(origin + '/host');
  const view = page.frameLocator('iframe');
  await view.getByText(/Could not check available dates/).waitFor();
  assert.equal(await view.locator('canvas').count(), 0);
  await view.getByRole('button', { name: 'Retry' }).click();
  await view.locator('.viirs-map[aria-busy="false"]').waitFor();
  assert.match(await view.locator('.viirs-result').innerText(), /NDSI 46/);

  const replay = (params: unknown) =>
    page.evaluate((params) => {
      document
        .querySelector('iframe')
        .contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params }, '*');
    }, params);
  await replay({ structuredContent: { ...output.structuredContent, url: undefined } });
  await view.getByText('Satellite snow cover is unavailable.').waitFor();
  assert.equal(await view.locator('canvas').count(), 0);
  assert.equal(await view.locator('footer a').getAttribute('href'), origin + '/en/snow-cover');
  await replay({ isError: true, content: [{ type: 'text', text: 'Unavailable' }] });
  await view.getByText('衛星積雪域データを取得できませんでした。').waitFor();
  assert.deepEqual(errors, []);
});

test('Web and MCP draw each snow cover class in its legend color', async (t) => {
  const { page, output, errors } = await openViews(t, env, args);
  const bands = indexedTile(1, 2, 3, 4, 5);
  await page.route('**/api/snow-cover/**/*.png', (route) =>
    route.fulfill({ body: bands, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } }),
  );
  for (const app of [false, true]) {
    await page.goto(app ? origin + '/host' : output.structuredContent.url);
    const view = app ? page.frameLocator('iframe') : page;
    const canvas = view.locator('.viirs-map[aria-busy="false"] canvas');
    // At the selected point's native zoom the five bands are two pixels wide each.
    const colors = Object.values(palette).flatMap((color) => [rgba(color), rgba(color)]);
    assert.ok(PNG.sync.read(await canvas.screenshot()).data.includes(Buffer.concat(colors)));
    for (const [name, color] of Object.entries(palette)) {
      const swatch = await view
        .locator('.viirs-' + name)
        .evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
      assert.equal(swatch, 'rgb(' + rgba(color).subarray(0, 3).join(', ') + ')', name);
    }
  }
  assert.deepEqual(errors, []);
});

test('missing VIIRS tiles are gray with a warning while valid transparent tiles show ocean', async (t) => {
  const ocean = indexedTile(0);
  const missing = {
    ...env,
    RAW: {
      async get(key: string) {
        if (!key.endsWith('.png')) return env.RAW.get(key);
        return key.includes(dates[0]) ? null : { body: ocean, httpEtag: '"ocean"' };
      },
    },
  } as unknown as Env;
  const { page, output, errors } = await openViews(t, missing, args);
  for (const app of [false, true]) {
    await page.goto(app ? origin + '/host' : output.structuredContent.url);
    const view = app ? page.frameLocator('iframe') : page;
    const canvas = view.locator('.viirs-map[aria-busy="false"] canvas');
    const warning = view.locator('.viirs-warning');
    await canvas.waitFor();
    assert.match(await warning.innerText(), /gray as missing data/);
    assert.ok(PNG.sync.read(await canvas.screenshot()).data.includes(rgba(palette.missing)));
    await view.locator('.viirs-tools select').selectOption(dates[1]);
    await view.getByText(/NDSI 0/).waitFor();
    await canvas.waitFor();
    assert.ok(!(await warning.isVisible()));
    assert.ok(PNG.sync.read(await canvas.screenshot()).data.includes(rgba(palette.water)));
  }
  assert.deepEqual(errors, []);
});

test('the missing tile warning follows the visible zoom level, including cached tiles', async (t) => {
  // Start at the center of Show Japan so zooming back in returns to the same tile.
  const { page, output, errors } = await openViews(t, env, { latitude: 33.98427, longitude: 138, lang: 'en' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let requests = 0;
  await page.route('**/9/452/204.png', (route) => {
    requests++;
    return route.fulfill({ status: 404 });
  });
  await page.goto(output.structuredContent.url);
  const canvas = page.locator('.viirs-map[aria-busy="false"] canvas');
  async function checkVisibleTiles(missing: boolean) {
    const pixels = PNG.sync.read(await canvas.screenshot()).data;
    assert.ok(pixels.includes(rgba(palette.earlier)));
    assert.equal(pixels.includes(rgba(palette.missing)), missing);
    assert.equal(await page.locator('.viirs-warning').isVisible(), missing);
  }
  await checkVisibleTiles(true);
  await page.getByRole('button', { name: 'Show Japan' }).click();
  await page.getByText('Sapporo', { exact: true }).waitFor();
  await checkVisibleTiles(false);
  await page.getByRole('button', { name: 'Zoom in' }).click({ clickCount: 6 });
  await checkVisibleTiles(true);
  assert.equal(requests, 1);
  assert.deepEqual(errors, []);
});

test('a stalled tile during a date change hides the old map until timeout, then shows a gap', async (t) => {
  const { page, errors } = await openViews(t, env, args);
  // Trigger the tile deadline after checking the loading state, without waiting ten seconds.
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => {
      if (ms !== 10000) return timeout(ms);
      const controller = new AbortController();
      window.addEventListener('tile-timeout', () => controller.abort(new DOMException('Timeout', 'TimeoutError')), {
        once: true,
      });
      return controller.signal;
    };
  });
  const stalled = origin + '/api/snow-cover/' + dates[1] + '/9/452/199.png';
  await page.route(stalled, () => {});
  await page.goto(origin + '/host');
  const view = page.frameLocator('iframe');
  const ready = view.locator('.viirs-map[aria-busy="false"] canvas');
  const loading = view.locator('.viirs-loading');
  assert.ok(PNG.sync.read(await ready.screenshot()).data.includes(rgba(palette.earlier)));
  await Promise.all([
    page.waitForRequest(stalled),
    page.waitForEvent('requestfinished', (r) => r.url().endsWith('/9/451/199.png')),
    view.locator('.viirs-tools select').selectOption(dates[1]),
  ]);
  await loading.waitFor();
  assert.equal(await loading.innerText(), 'Loading…');
  assert.ok(!(await view.locator('.viirs-map canvas').isVisible()));
  await view.locator('html').dispatchEvent('tile-timeout');
  await ready.waitFor();
  assert.ok(!(await loading.isVisible()));
  await view.getByText(/gray as missing data/).waitFor();
  const pixels = PNG.sync.read(await ready.screenshot()).data;
  assert.ok(pixels.includes(rgba(palette.missing)));
  assert.ok(pixels.includes(rgba(palette.clear)));
  assert.ok(!pixels.includes(rgba(palette.earlier)));
  assert.deepEqual(errors, []);
});

test('350px Web and MCP maps open from Hokkaido to southern Nagano and expand to all of Japan', async (t) => {
  const { page, output, errors } = await openViews(t, env, { lang: 'en' }, 350);
  await page.setViewportSize({ width: 350, height: 850 });
  for (const app of [false, true]) {
    await page.goto(app ? origin + '/host' : output.structuredContent.url);
    const view = app ? page.frameLocator('iframe') : page;
    const canvas = view.locator('.viirs-map[aria-busy="false"] canvas');
    const { width, height } = await canvas.evaluate((el) => el.getBoundingClientRect().toJSON());
    // Probe the center line, away from the zoom and scale controls.
    async function point(y: number) {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/api/snow-cover?date=') && r.ok()),
        canvas.click({ position: { x: Math.floor(width / 2), y } }),
      ]);
      return (await response.json()).point;
    }
    const north = await point(height * 0.01);
    const south = await point(height * 0.99);
    assert.ok(Math.abs(north.longitude - 140.4) < 0.1);
    assert.ok(north.latitude > 45.53);
    assert.ok(south.latitude > 34 && south.latitude < 35.2);

    await view.getByRole('button', { name: 'Show Japan' }).click();
    // The national bounds are nearly square in Mercator. Allow for extra space on a tall phone.
    const inset = Math.max(14, Math.round((height - width) / 2) + 16);
    assert.ok((await point(inset)).latitude > 45.53);
    assert.ok((await point(height - inset)).latitude < 20.42);
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/2/3/1.png') && r.ok()),
      view.getByRole('button', { name: 'Zoom out' }).click(),
    ]);
    assert.ok(PNG.sync.read(await canvas.screenshot()).data.includes(rgba(palette.earlier)));
  }
  assert.deepEqual(errors, []);
});

test('Web and MCP map searches center the selected station, ski resort or mountain on the chosen date', async (t) => {
  const { page, errors } = await openViews(t, env, { lang: 'en' });
  let catalogs = 0;
  page.on('request', (request) => {
    if (request.url() === origin + '/viirs/places.json') catalogs++;
  });
  for (const app of [false, true]) {
    const before = catalogs;
    await page.goto(origin + (app ? '/host' : '/snow-cover'));
    const view = app ? page.frameLocator('iframe') : page;
    const search = view.locator('.viirs-tools input[role="combobox"]');
    const map = view.locator('.viirs-map[aria-busy="false"]');
    const pin = view.locator('.viirs-pin');
    await map.waitFor();
    assert.equal(catalogs, before);

    await search.fill('白馬岳');
    await view.getByRole('option', { name: /白馬岳/ }).waitFor();
    await search.press('Escape');
    assert.equal(await search.getAttribute('aria-expanded'), 'false');
    assert.equal(await pin.count(), 0);
    await view.locator('.viirs-tools select').selectOption(dates[1]);
    await map.waitFor();

    async function checkPoint(latitude: number, longitude: number) {
      const coordinates = latitude.toFixed(5) + '°N, ' + longitude.toFixed(5) + '°E';
      const result = view.locator('.viirs-result').filter({ hasText: coordinates });
      assert.match(await result.innerText(), /NDSI 0/);
      assert.equal(await search.getAttribute('aria-expanded'), 'false');
      const url = new URL(app ? await view.locator('footer a').getAttribute('href') : page.url());
      assert.equal(url.searchParams.get('date'), dates[1]);
      assert.equal(Number(url.searchParams.get('latitude')).toFixed(5), latitude.toFixed(5));
      assert.equal(Number(url.searchParams.get('longitude')).toFixed(5), longitude.toFixed(5));
      await map.waitFor();
      const frame = await map.boundingBox();
      const marker = await pin.boundingBox();
      assert.ok(Math.abs(marker.x + marker.width / 2 - (frame.x + frame.width / 2)) < 2);
      assert.ok(Math.abs(marker.y + marker.height / 2 - (frame.y + frame.height / 2)) < 2);
    }

    await search.fill(app ? 'hakuba' : 'はくば');
    const station = view.getByRole('option', { name: app ? /Station/i : /観測所/ });
    assert.match(await station.innerText(), app ? /Hakuba/ : /白馬/);
    await search.press('ArrowDown');
    assert.equal(await station.getAttribute('aria-selected'), 'true');
    await search.press('Enter');
    await checkPoint(36.69833, 137.86167);

    await search.fill('八方尾根');
    const resort = view.getByRole('option', { name: /白馬八方尾根スキー場/ });
    assert.match(await resort.innerText(), app ? /Ski resort/i : /上部/);
    assert.ok(await view.locator('body').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await resort.click();
    await checkPoint(36.696971, 137.799283);

    await search.fill('白馬乗鞍岳');
    const mountain = view.getByRole('option', { name: /乗鞍岳/ });
    assert.match(await mountain.innerText(), app ? /Mountain/i : /山/);
    await mountain.click();
    await checkPoint(36.788274, 137.799157);
    assert.equal(catalogs, before + 1);
  }
  assert.deepEqual(errors, []);
});

test('map search retries a failed catalog, waits for IME input and keeps the latest selection', async (t) => {
  const { page, errors } = await openViews(t, env, args);
  await page.setViewportSize({ width: 350, height: 840 });
  await page.route('**/viirs/places.json', (route) => route.abort(), { times: 1 });
  await page.goto(origin + '/snow-cover');
  const search = page.getByRole('combobox', { name: /観測所/ });
  await search.fill('富士山');
  await page.getByText(/候補を読み込めません/).waitFor();
  await search.fill('該当なし');
  await page.getByText(/見つかりません/).waitFor();
  await search.dispatchEvent('compositionstart');
  await search.fill('高尾山');
  await search.press('Enter');
  assert.equal(await search.getAttribute('aria-expanded'), 'false');
  await search.dispatchEvent('compositionend');
  const twins = page.getByRole('option', { name: /高尾山.*和歌山県.*941 m/ });
  await twins.first().waitFor();
  assert.equal(new Set(await twins.allTextContents()).size, 2);
  assert.equal(await page.locator('.viirs-pin').count(), 0);

  // Switch dates while the original point request is still in flight.
  await page.route('**/api/snow-cover?date=' + dates[0] + '&*', () => {}, { times: 1 });
  await search.fill('白馬');
  await Promise.all([
    page.waitForRequest((request) => request.url().includes('latitude=36.696971')),
    page.getByRole('option', { name: /白馬八方尾根スキー場/ }).click(),
  ]);
  await page.locator('.viirs-tools select').selectOption(dates[1]);
  await page
    .locator('.viirs-result')
    .filter({ hasText: /白馬八方尾根スキー場.*上部.*NDSI 0/ })
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get('date'), dates[1]);
  await page.locator('.viirs-map canvas').click({ position: { x: 80, y: 110 } });
  await page
    .locator('.viirs-result')
    .filter({ hasText: /NDSI 0/, hasNotText: /白馬/ })
    .waitFor();
  assert.deepEqual(errors, []);
});

test('Web and the sandboxed MCP App render the same interactive VIIRS tiles and point dates', async (t) => {
  const { page, output, errors } = await openViews(t, env, args);
  for (const app of [false, true]) {
    await page.goto(app ? origin + '/host' : output.structuredContent.url);
    const view = app ? page.frameLocator('iframe') : page;
    const map = view.locator('.viirs-map');
    const result = view.locator('.viirs-result');
    const pin = view.locator('.viirs-pin');
    await pin.waitFor();
    assert.match(await result.innerText(), /NDSI 46 · Observed 2026-12-24 UTC/);
    const checkTile = async (rgb: string) => {
      for (let i = 0; i < 15; i++) {
        const image = PNG.sync.read(await map.screenshot());
        if (image.data.includes(rgba(rgb))) return;
      }
      assert.fail('Tile was not drawn: ' + rgb + ' ' + errors.join(', '));
    };
    await checkTile(palette.earlier);
    await view.locator('.viirs-tools select').selectOption(dates[1]);
    await view.getByText(/NDSI 0 · Observed 2026-12-25 UTC/).waitFor();
    await checkTile(palette.clear);
    await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/snow-cover?date=') && response.ok()),
      map.locator('canvas').click({ position: { x: 105, y: 120 } }),
    ]);
    await view.getByText(/NDSI 0 · Observed 2026-12-25 UTC/).waitFor();
    assert.ok(!(await result.innerText()).includes('36.70000'));
    const scale = map.locator('.maplibregl-ctrl-scale');
    const before = await scale.innerText();
    await map.getByRole('button', { name: 'Zoom out' }).click();
    await scale.filter({ hasNotText: before }).waitFor();
    if (app) {
      assert.ok(await view.locator('body').evaluate((el) => el.scrollWidth <= el.clientWidth));
      await view.locator('footer a').click();
      assert.match(await page.locator('output').innerText(), /date=2026-12-25&latitude=/);
    } else {
      const search = new URL(page.url()).search;
      assert.match(search, /date=2026-12-25&latitude=/);
      assert.ok((await page.locator('.data-format a').getAttribute('href'))?.endsWith(search));
    }
    await view.getByRole('button', { name: 'Show Japan' }).click();
    await view.getByText('Sapporo', { exact: true }).waitFor();
    await checkTile(palette.clear);
  }
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return type.startsWith('webgl') ? null : get.call(this, type, ...rest);
    };
  });
  for (const app of [false, true]) {
    await page.goto(app ? origin + '/host' : output.structuredContent.url);
    const view = app ? page.frameLocator('iframe') : page;
    await view.getByText(/WebGL 2/).waitFor();
    if (app) {
      assert.match(await view.locator('.viirs-unavailable').innerText(), /NDSI 46 · Observed 2026-12-24 UTC/);
      assert.equal(await view.locator('footer a').getAttribute('href'), output.structuredContent.url);
    } else {
      assert.ok(await view.locator('.viirs-fallback form').isVisible());
    }
  }
  assert.deepEqual(errors, []);
});

// Use the local tree written by scripts/viirs/update.py --output. No network access or R2 writes.
const local = process.env.VIIRS_LOCAL_ROOT;
if (local)
  test('local NASA granules agree with MCP, the API and both rendered maps', async (t) => {
    const localEnv = {
      RAW: {
        async get(key: string, options?: { range: { offset: number; length: number } }) {
          const path = join(local, key);
          const range = options?.range;
          if (range) {
            const file = await open(path);
            try {
              const { buffer, bytesRead } = await file.read(Buffer.alloc(range.length), 0, range.length, range.offset);
              return new Response(buffer.subarray(0, bytesRead));
            } finally {
              await file.close();
            }
          }
          const body = await readFile(path);
          if (key.endsWith('.json')) return new Response(body);
          return { body, httpEtag: '"local"' };
        },
      },
      MCP_USAGE: { writeDataPoint() {} },
    } as unknown as Env;
    // Hakuba pixel center used by the publisher's independent check.
    const selection = { latitude: 36.75483991938462, longitude: 137.7802276611328, lang: 'ja' };
    const { page, output, errors, call, web } = await openViews(t, localEnv, selection, 500);
    const latest = output.structuredContent;
    for (const date of latest.dates) {
      const result = (await call({ ...selection, date })).structuredContent;
      const url = new URL(result.url);
      url.pathname = '/api/snow-cover';
      assert.deepEqual(await (await web.request(url.href, {}, localEnv)).json(), result);
      const grid = await readFile(join(local, 'viirs/v1', date, 'h29v05.bin'));
      const offset = (973 * 3000 + 116) * 2;
      assert.equal(result.point.code, grid[offset]);
      const days = grid[offset] <= 100 && grid[offset + 1] < 255 ? grid[offset + 1] : null;
      assert.equal(result.point.cloudPersistenceDays, days);
      assert.equal(
        result.point.observedDate,
        days === null ? null : new Date(Date.parse(date) - days * 86400000).toISOString().slice(0, 10),
      );
      t.diagnostic(JSON.stringify({ date, point: result.point }));
    }
    for (const app of [false, true]) {
      await page.goto(app ? origin + '/host' : latest.url);
      const view = app ? page.frameLocator('iframe') : page;
      const ready = view.locator('.viirs-map[aria-busy="false"]');
      await ready.waitFor();
      if (latest.point.ndsi !== null)
        assert.match(await view.locator('.viirs-result').innerText(), new RegExp('NDSI ' + latest.point.ndsi + '\\b'));
      if (app) await view.locator('body').screenshot({ path: '.tmp/viirs-real-hakuba.png' });
      const pin = view.locator('.viirs-pin');
      const previous = await pin.getAttribute('style');
      await view.locator('.viirs-map canvas').press('ArrowRight');
      await view.locator(`.viirs-pin[style="${previous}"]`).waitFor({ state: 'detached' });
      await view.getByRole('button', { name: '全国表示' }).click();
      await view.getByText('札幌', { exact: true }).waitFor();
      await ready.waitFor();
      assert.ok(!(await view.locator('.viirs-warning').isVisible()));
      const data = PNG.sync.read(await ready.locator('canvas').screenshot()).data;
      assert.ok([palette.clear, palette.today, palette.earlier].some((color) => data.includes(rgba(color))));
      if (app) await view.locator('body').screenshot({ path: '.tmp/viirs-real-app.png' });
      else await page.screenshot({ path: '.tmp/viirs-real-web.png', fullPage: true });
      for (const date of latest.dates.slice(1)) {
        const switched = page.waitForResponse(
          (response) => response.url().includes('/api/snow-cover/' + date + '/') && response.ok(),
        );
        await view.locator('.viirs-tools select').selectOption(date);
        await switched;
        await ready.waitFor();
        assert.ok(!(await view.locator('.viirs-warning').isVisible()));
      }
    }
    await page.goto(origin + '/snow-cover');
    await page.getByText('札幌', { exact: true }).waitFor();
    assert.equal(await page.locator('.viirs-pin').count(), 0);
    assert.equal(await page.locator('.viirs-tools select').inputValue(), latest.date);
    assert.deepEqual(errors, []);
  });
