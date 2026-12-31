import assert from 'node:assert/strict';
import test from 'node:test';
import { relayAvalanche } from '../../apps/heartbeat/src/avalanche';
import { createWebApp } from '../../apps/worker/src/web';
import { avalancheData, avalancheEnv } from '../support/avalanche';

const now = Date.parse('2026-12-25T10:00:00+09:00');
const sample = avalancheData(now);
const app = createWebApp();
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
  const env = avalancheEnv(now);
  env.HEARTBEAT.avalanche = (source, approved) => relayAvalanche(bindings, source, approved);
  return { store, cache, upstream, bindings, env };
}

test('five location page loads fetch only one ratings feed and one GeoJSON collection through shared KV', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, upstream, bindings, env } = cacheFixture(t);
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
  await relayAvalanche({ ...bindings, JAN_RATINGS_URL: 'https://example.nadare.jp/changed/' }, 'ratings', ['demo']);
  assert.equal(upstream.mock.callCount(), 6);
});

test('at 22:00 JST only the absence of a bulletin is cached for five page loads', async (t) => {
  const end = Date.parse(sample.ratings[0].avalanche_information.expires_at);
  t.mock.timers.enable({ apis: ['Date'], now: end - 60500 });
  const { store, upstream, bindings, env } = cacheFixture(t);
  const read = () => relayAvalanche(bindings, 'ratings', ['demo']);
  assert.deepEqual(await read(), sample.ratings);
  const [stored] = store.values();
  assert.equal(stored.expiration, end / 1000);
  assert.equal(JSON.parse(stored.value).expiration, end / 1000);
  t.mock.timers.tick(60500);
  const expired = [{ ...sample.ratings[0], avalanche_information: null }];
  for (let i = 0; i < 5; i++) {
    const response = await app.request('https://powder.example/en/avalanche?region=demo', {}, env);
    const html = await response.text();
    assert.match(html, /No current bulletin/);
    assert.doesNotMatch(html, /jan-current|#f7941e|nadare.jp\/example/);
  }
  assert.equal(upstream.mock.callCount(), 2);
  function assertNoBulletinStored() {
    const [entry] = store.values();
    assert.equal(entry.expiration, Date.now() / 1000 + 900);
    assert.deepEqual(JSON.parse(entry.value).value, expired);
    assert.doesNotMatch(entry.value, /url_ja|url_en|level|#f7941e|nadare.jp\/example/);
  }
  assertNoBulletinStored();
  t.mock.timers.tick(90 * 60_000);
  upstream.mock.mockImplementationOnce(async () => Response.json(expired));
  assert.deepEqual(await read(), expired);
  assertNoBulletinStored();
  t.mock.timers.tick(30 * 60_000);
  assert.deepEqual(await read(), expired);
  assertNoBulletinStored();
  assert.equal(upstream.mock.callCount(), 4);
});

test('a bulletin delivered early leaves other regions available and appears at its issue time', async (t) => {
  const demo = sample.ratings[0];
  const issued = Date.parse(demo.avalanche_information.announced_at);
  t.mock.timers.enable({ apis: ['Date'], now: issued - 10 * 60_000 });
  const { store, upstream, env } = cacheFixture(t);
  env.AVALANCHE_REGION_CODES = 'demo,early';
  const other = {
    ...demo,
    avalanche_information: {
      ...demo.avalanche_information,
      announced_at: demo.avalanche_information.announced_at.replace('T07', 'T06'),
    },
  };
  const early = { ...demo, code: 'early' };
  upstream.mock.mockImplementation(async () => Response.json([other, early]));
  const load = async (params: string) => {
    const response = await app.request('https://powder.example/en/avalanche' + params, {}, env);
    assert.equal(response.status, 200);
    return response.text();
  };
  assert.match(await load(''), /region=early/);
  assert.match(await load('?region=demo'), /Considerable/);
  const withheld = await load('?region=early');
  assert.match(withheld, /No current bulletin/);
  assert.doesNotMatch(withheld, /Considerable|jan-current/);
  assert.equal(upstream.mock.callCount(), 1);
  // The usual 15 minutes would keep the absence of this bulletin five minutes past its issue time.
  const [entry] = store.values();
  assert.equal(entry.expiration, issued / 1000);
  assert.deepEqual(JSON.parse(entry.value).value, [other, { ...early, avalanche_information: null }]);
  t.mock.timers.tick(10 * 60_000);
  assert.match(await load('?region=early'), /Considerable/);
  assert.equal(upstream.mock.callCount(), 2);
  assert.equal([...store.values()][0].expiration, issued / 1000 + 900);
});

test('five web searches cache only approved ratings despite a malformed unapproved bulletin', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, upstream, env } = cacheFixture(t);
  const data = avalancheData(now);
  const demo = data.ratings[0];
  data.ratings.push(
    { ...demo, code: 'second', avalanche_information: { ...demo.avalanche_information, url_ja: 'invalid' } },
    { ...demo, code: 'third' },
  );
  upstream.mock.mockImplementation(async () => Response.json(data.ratings));
  const load = () => app.request('https://powder.example/avalanche?region=demo', {}, env);
  for (let i = 0; i < 5; i++) assert.match(await (await load()).text(), /警戒/);
  assert.equal(upstream.mock.callCount(), 1);
  assert.deepEqual(JSON.parse([...store.values()][0].value).value, sample.ratings);
  env.AVALANCHE_REGION_CODES = 'demo,second';
  assert.equal((await load()).status, 503);
  assert.equal((await load()).status, 503);
  assert.equal(upstream.mock.callCount(), 3);
  assert.equal(store.size, 1);
});

test('narrowing approvals fetches fresh ratings even if the old cache covers the smaller set', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const { upstream, bindings } = cacheFixture(t);
  const demo = sample.ratings[0];
  const both = [demo, { ...demo, code: 'second' }];
  upstream.mock.mockImplementationOnce(async () => Response.json(both));
  assert.deepEqual(await relayAvalanche(bindings, 'ratings', ['demo', 'second']), both);
  assert.deepEqual(await relayAvalanche(bindings, 'ratings', ['second', 'demo']), both);
  assert.equal(upstream.mock.callCount(), 1);
  const updated = [{ ...demo, avalanche_information: null }];
  upstream.mock.mockImplementationOnce(async () => Response.json(updated));
  assert.deepEqual(await relayAvalanche(bindings, 'ratings', ['demo']), updated);
  assert.equal(upstream.mock.callCount(), 2);
});

test('honor shorter upstream lifetimes and never cache failures or malformed feeds', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, upstream, bindings } = cacheFixture(t);
  const read = () => relayAvalanche(bindings, 'ratings', ['demo']);
  for (const response of [
    Response.json(sample.ratings, { status: 503 }),
    Response.json({ error: 'not available' }),
    Response.json([{ ...sample.ratings[0], avalanche_information: {} }]),
    ...['no-store', 'private', 'no-cache', 'max-age=0'].map((control) =>
      Response.json(sample.ratings, { headers: { 'cache-control': control } }),
    ),
    Response.json(sample.ratings, { headers: { age: '900' } }),
  ]) {
    upstream.mock.mockImplementationOnce(async () => response);
    await read();
    assert.equal(store.size, 0);
  }
  assert.equal(await relayAvalanche(bindings, 'ratings', ['demo', 'missing']), null);
  assert.equal(store.size, 0);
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
  const read = () => relayAvalanche(bindings, 'ratings', ['demo']);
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
  assert.deepEqual(await relayAvalanche(bindings, 'ratings', ['demo']), sample.ratings);
  assert.equal(store.size, 0);
  upstream.mock.mockImplementationOnce(async () => Response.json(sample.areas, { headers: { age: '3541' } }));
  assert.deepEqual(await relayAvalanche(bindings, 'areas'), sample.areas);
  assert.equal(store.size, 0);
  assert.deepEqual(await relayAvalanche(bindings, 'areas'), sample.areas);
  assert.equal([...store.values()][0].expiration, Math.floor(Date.now() / 1000) + 3600);
});
