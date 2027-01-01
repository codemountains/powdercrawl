import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { chargeReads, checkBudgets, clientKey } from '../../apps/worker/src/rate-limit';

type Environment = { name: string; ratelimits: { name: string; simple: { limit: number; period: number } }[] };
const config: Environment & { env: Record<string, Environment> } = JSON.parse(
  readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'),
);

function budgets(requests: boolean, reads: boolean, mode?: string) {
  const calls: Array<{ budget: string } & RateLimitOptions> = [];
  const binding = (budget: string, success: boolean) => ({
    limit: async (options: RateLimitOptions) => {
      calls.push({ budget, ...options });
      return { success };
    },
  });
  const env = {
    REQUEST_LIMIT: binding('requests', requests),
    READ_LIMIT: binding('reads', reads),
    READ_LIMIT_MODE: mode,
  } as unknown as Env;
  return { env, calls };
}

test('IPv4 clients keep their address and IPv6 clients share their /64 network', () => {
  const cases: [string | null, string | undefined][] = [
    [null, undefined],
    ['', undefined],
    ['192.0.2.1', '192.0.2.1'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:0001:0002:ffff::1', '2001:db8:1:2::/64'],
    ['2001:db8:1:2::', '2001:db8:1:2::/64'],
    ['2001:db8:0:0:1:0:0:1', '2001:db8:0:0::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['64:ff9b::192.0.2.1', '64:ff9b:0:0::/64'],
    // Cloudflare sets the header, so anything unparsable is still one client's key.
    ['ZZ:not-an-address', 'ZZ:not-an-address'],
  ];
  for (const [address, key] of cases) assert.equal(clientKey(address), key, String(address));
});

test('the request budget refuses first, and the read budget refuses only when enforced', async () => {
  assert.equal(await checkBudgets(budgets(true, true, 'enforce').env, 'k'), undefined);
  assert.equal(await checkBudgets(budgets(false, false, 'enforce').env, 'k'), 'requests');
  assert.equal(await checkBudgets(budgets(true, false, 'enforce').env, 'k'), 'reads');
  assert.equal(await checkBudgets(budgets(true, false, 'shadow').env, 'k'), 'reads-shadow');
  assert.equal(await checkBudgets(budgets(true, false).env, 'k'), 'reads-shadow');

  const { env, calls } = budgets(true, true);
  await checkBudgets(env, '192.0.2.1');
  assert.deepEqual(calls, [
    { budget: 'requests', key: '192.0.2.1' },
    { budget: 'reads', key: '192.0.2.1' },
  ]);
});

test('a served request pays one read unit per ten rows, including the unit the check spent', async () => {
  const cases: [number, number[]][] = [
    [0, []],
    [10, []],
    [11, [1]],
    [95, [9]],
    [235, [23]],
  ];
  for (const [rowsRead, deltas] of cases) {
    const { env, calls } = budgets(true, true);
    await chargeReads(env, '192.0.2.1', rowsRead);
    assert.deepEqual(
      calls,
      deltas.map((delta) => ({ budget: 'reads', key: '192.0.2.1', delta })),
      String(rowsRead),
    );
  }
});

test('satellite tiles, weather playback and the site have independent per-client budgets', async (t) => {
  t.mock.method(console, 'log', () => {});
  const { env, calls } = budgets(true, true, 'enforce');
  const key = '192.0.2.1';
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  const get = (path: string) =>
    worker.fetch(new Request('https://powder.example' + path, { headers: { 'CF-Connecting-IP': key } }), env, ctx);
  const day = { date: '2026-12-26', retrievedAt: '2026-12-27T00:00:00Z', tiles: { h29v05: 'source.h5' } };
  const capacity = config.env.production.ratelimits.find((limit) => limit.name === 'SNOW_TILE_LIMIT')!.simple.limit;
  assert.ok(capacity >= 152, 'A minute of panning and zooming requested 152 distinct tiles');
  const weatherCapacity = config.env.production.ratelimits.find((limit) => limit.name === 'WEATHER_MAP_LIMIT')!.simple
    .limit;
  // Two viewers on one IP replayed the previous day at two locations with 674 requests.
  // Allow two passes including 48 forecast hours with surface and upper grids per viewer.
  assert.ok(weatherCapacity >= 2 * (674 + 2 * 48 * 2));
  let tiles = 0;
  let weather = 0;
  Object.assign(env, {
    FORECAST_ENABLED: 'true',
    WEATHER_MAP_LIMIT: {
      async limit(options: RateLimitOptions) {
        assert.deepEqual(options, { key });
        return { success: ++weather <= weatherCapacity };
      },
    },
    SNOW_TILE_LIMIT: {
      async limit(options: RateLimitOptions) {
        assert.deepEqual(options, { key });
        return { success: ++tiles <= capacity };
      },
    },
    RAW: {
      async get(name: string) {
        if (name.endsWith('index.json')) return Response.json({ days: [day] });
        if (name.endsWith('.bin')) return new Response(Uint8Array.of(53, 15));
        return { body: Uint8Array.of(137, 80, 78, 71), httpEtag: '"tile"' };
      },
    },
  });
  const tile = '/api/snow-cover/2026-12-26/9/451/199.png';
  for (let i = 0; i < capacity; i++) assert.equal((await get(tile)).status, 200);
  const denied = await get(tile);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('retry-after'), '60');
  assert.equal(denied.headers.get('access-control-allow-origin'), '*');
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  const grid = '/api/weather-map/ifs/2026122600/2026122603-surface.bin';
  assert.equal((await get(grid)).status, 200);
  assert.equal(weather, 1);
  weather = weatherCapacity - 1;
  assert.equal((await get(grid)).status, 200);
  for (const path of [
    '/api/weather-map/snow/2026122600/8/225/99.png',
    '/api/weather-map/snow/2026122600/mask.geojson',
    grid,
    '/api/weather-map/ifs/2026122600/2026122603-upper.bin',
  ]) {
    const response = await get(path);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('retry-after'), '60');
  }
  assert.equal(weather, weatherCapacity + 4);
  assert.equal(tiles, capacity + 1);
  assert.deepEqual(calls, []);
  const point = await get('/api/snow-cover?latitude=36.7&longitude=137.83');
  assert.equal(point.status, 200);
  assert.equal((await point.json()).point.ndsi, 53);
  assert.deepEqual(calls, [
    { budget: 'requests', key },
    { budget: 'reads', key },
  ]);
});

test('a refused client is told to retry after the period of all client limits in every environment', async () => {
  const refuse = { limit: async () => ({ success: false }) };
  const env = { DB: {}, REQUEST_LIMIT: refuse, READ_LIMIT: refuse } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const retryAfter = async (request: Request) => {
    const response = await worker.fetch(request, env, ctx);
    assert.equal(response.status, 429, request.url);
    return Number(response.headers.get('retry-after'));
  };
  const wait = await retryAfter(new Request('https://powder.example/stations/48141', { headers }));
  assert.equal(await retryAfter(new Request('https://powder.example/mcp', { method: 'POST', headers })), wait);
  const api = await worker.fetch(new Request('https://powder.example/api/snow-cover', { headers }), env, ctx);
  assert.equal(api.status, 429);
  assert.equal(Number(api.headers.get('retry-after')), wait);
  assert.equal(api.headers.get('access-control-allow-origin'), '*');
  assert.ok((await api.json()).error);
  assert.equal(await retryAfter(new Request('https://powder.example/api/weather-map', { headers })), wait);

  for (const { name, ratelimits } of [config, ...Object.values(config.env)]) {
    const periods = Object.fromEntries(ratelimits.map((limit) => [limit.name, limit.simple.period]));
    assert.deepEqual(
      periods,
      { REQUEST_LIMIT: wait, READ_LIMIT: wait, FORECAST_LIMIT: wait, SNOW_TILE_LIMIT: wait, WEATHER_MAP_LIMIT: wait },
      name,
    );
  }
});
