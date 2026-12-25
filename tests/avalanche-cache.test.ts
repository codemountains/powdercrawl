import assert from 'node:assert/strict';
import test from 'node:test';
import { relayAvalanche } from '../apps/heartbeat/src/avalanche';
import { createWebApp } from '../apps/worker/src/web';
import { avalancheData, avalancheEnv } from './support/avalanche';

const now = Date.parse('2026-12-25T10:00:00+09:00');
const sample = avalancheData(now);
const endpoints = {
  JAN_RATINGS_URL: 'https://example.nadare.jp/first/',
  JAN_AREAS_URL: 'https://example.nadare.jp/second/',
};

function cacheFixture(t: test.TestContext) {
  // Simulate a replica that still returns old bytes after expiration.
  const store = new Map<string, { value: string; expiration: number }>();
  const cache = {
    async get(key: string, format: string) {
      assert.equal(format, 'json');
      const item = store.get(key);
      return item ? JSON.parse(item.value) : null;
    },
    async put(key: string, value: string, { expiration }: { expiration: number }) {
      store.set(key, { value, expiration });
    },
  };
  const bindings = { ...endpoints, AVALANCHE_CACHE: cache };
  const upstream = t.mock.method(globalThis, 'fetch', async (url: URL) =>
    Response.json(url.href === endpoints.JAN_AREAS_URL ? sample.areas : sample.ratings),
  );
  return { store, cache, upstream, bindings };
}

test('five location page loads fetch only one ratings feed and one GeoJSON collection through shared KV', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, upstream, bindings } = cacheFixture(t);
  const app = createWebApp();
  const env = avalancheEnv(now);
  env.HEARTBEAT.avalanche = (source) => relayAvalanche(bindings, source);
  async function load() {
    const response = await app.request('https://powder.example/avalanche?query=白馬岳', {}, env);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /警戒/);
  }
  for (let i = 0; i < 5; i++) await load();
  assert.equal(upstream.mock.callCount(), 2);
  assert.deepEqual(
    [...store.values()].map((r) => r.expiration - now / 1000).sort((a, b) => a - b),
    [900, 3600],
  );
  for (const { value, expiration } of store.values()) assert.equal(JSON.parse(value).expiration, expiration);
  for (const key of store.keys()) assert.doesNotMatch(key, /nadare|白馬|query/);
  t.mock.timers.tick(900_000);
  await load();
  assert.equal(upstream.mock.callCount(), 3);
  assert.equal(upstream.mock.calls.at(-1)!.arguments[0].href, endpoints.JAN_RATINGS_URL);
  t.mock.timers.tick(2_700_000);
  await load();
  assert.equal(upstream.mock.callCount(), 5);
  await relayAvalanche({ ...bindings, JAN_RATINGS_URL: 'https://example.nadare.jp/changed/' }, 'ratings');
  assert.equal(upstream.mock.callCount(), 6);
});

test('cache retention ends by 22:00 JST even if the upstream returns expired ratings', async (t) => {
  const end = Date.parse(sample.ratings[0].avalanche_information.expires_at);
  t.mock.timers.enable({ apis: ['Date'], now: end - 60500 });
  const { store, upstream, bindings } = cacheFixture(t);
  const read = () => relayAvalanche(bindings, 'ratings');
  assert.deepEqual(await read(), sample.ratings);
  const [stored] = store.values();
  assert.equal(stored.expiration, end / 1000);
  assert.equal(JSON.parse(stored.value).expiration, end / 1000);
  t.mock.timers.tick(60500);
  const expired = [{ ...sample.ratings[0], avalanche_information: null }];
  assert.deepEqual(await read(), expired);
  assert.equal(upstream.mock.callCount(), 2);
  assert.equal([...store.values()][0], stored);
  t.mock.timers.tick(2 * 3_600_000);
  assert.deepEqual(await read(), expired);
  assert.deepEqual(JSON.parse([...store.values()][0].value).value, expired);
});

test('honor shorter upstream lifetimes and never cache failures or malformed feeds', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, upstream, bindings } = cacheFixture(t);
  const read = () => relayAvalanche(bindings, 'ratings');
  for (const response of [
    Response.json(sample.ratings, { status: 503 }),
    Response.json({ error: 'not available' }),
    Response.json([{ ...sample.ratings[0], avalanche_information: {} }]),
    Response.json(sample.ratings, { headers: { 'cache-control': 'no-store' } }),
    Response.json(sample.ratings, { headers: { age: '900' } }),
  ]) {
    upstream.mock.mockImplementationOnce(async () => response);
    await read();
    assert.equal(store.size, 0);
  }
  upstream.mock.mockImplementationOnce(async () => Response.json({ type: 'FeatureCollection', features: [] }));
  await relayAvalanche(bindings, 'areas');
  assert.equal(store.size, 0);
  upstream.mock.mockImplementationOnce(async () =>
    Response.json(sample.ratings, { headers: { 'cache-control': 'public, max-age=300', age: '80' } }),
  );
  await read();
  assert.equal([...store.values()][0].expiration, now / 1000 + 220);
});

test('a cache outage allows a live fetch but an upstream error cannot reuse a stale bulletin', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const { cache, upstream, bindings } = cacheFixture(t);
  const read = () => relayAvalanche(bindings, 'ratings');
  assert.deepEqual(await read(), sample.ratings);
  t.mock.timers.tick(900_000);
  upstream.mock.mockImplementationOnce(async () => Response.json(null, { status: 503 }));
  assert.equal(await read(), null);
  const fail = async () => {
    throw new Error('Cache unavailable');
  };
  t.mock.method(cache, 'get', fail);
  t.mock.method(cache, 'put', fail);
  assert.deepEqual(await read(), sample.ratings);
});

test('a sub-minute lifetime skips KV writes while the bulletin remains available until 22:00', async (t) => {
  const end = Date.parse(sample.ratings[0].avalanche_information.expires_at);
  t.mock.timers.enable({ apis: ['Date'], now: end - 59_999 });
  const { store, bindings, upstream } = cacheFixture(t);
  assert.deepEqual(await relayAvalanche(bindings, 'ratings'), sample.ratings);
  assert.equal(store.size, 0);
  upstream.mock.mockImplementationOnce(async () => Response.json(sample.areas, { headers: { age: '3541' } }));
  assert.deepEqual(await relayAvalanche(bindings, 'areas'), sample.areas);
  assert.equal(store.size, 0);
  assert.deepEqual(await relayAvalanche(bindings, 'areas'), sample.areas);
  assert.equal([...store.values()][0].expiration, Math.floor(Date.now() / 1000) + 3600);
});
