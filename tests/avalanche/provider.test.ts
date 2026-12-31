import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { relayAvalanche } from '../../apps/heartbeat/src/avalanche';
import { areas, levelName, ratings } from '../../apps/worker/src/avalanche/provider';
import type { Env } from '../../apps/worker/src/env';
import { avalancheData, avalancheEnv } from '../support/avalanche';

const now = Date.parse('2026-12-24T07:00:00+09:00');
const sample = avalancheData(now);
const region = sample.ratings[0];
const bulletin = region.avalanche_information;
const feature = sample.areas.features[0];

function provider(response: unknown): Env {
  return { HEARTBEAT: { avalanche: async () => response } } as unknown as Env;
}

test('only the private Worker receives the configured JAN endpoints', () => {
  const caller = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const deploy = readFileSync(new URL('../../.github/workflows/deploy-workers.yml', import.meta.url), 'utf8');
  for (const key of ['JAN_RATINGS_URL', 'JAN_AREAS_URL']) {
    assert.ok(caller.includes(key + ': ${{ vars.' + key + ' }}'));
    assert.ok(deploy.includes(key + ': ${{ secrets.' + key + ' }}'));
    assert.ok(deploy.includes(key + ': (env.' + key + ' // "")'));
    assert.ok(!deploy.includes('vars.' + key));
    assert.ok(!deploy.includes('--var "' + key));
  }
  assert.ok(deploy.includes('AVALANCHE_WEB_ENABLED'));
  assert.match(deploy, /deploy --config apps\/heartbeat\/wrangler.jsonc --secrets-file/);
});

test('the private Worker selects a configured HTTPS source without accepting caller URLs or following redirects', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = {
    JAN_RATINGS_URL: 'https://example.nadare.jp/first/',
    JAN_AREAS_URL: 'https://example.nadare.jp/second/',
  };
  const fetch = t.mock.method(globalThis, 'fetch', async (url: URL) =>
    Response.json(url.href === env.JAN_RATINGS_URL ? sample.ratings : sample.areas),
  );
  for (const value of [
    undefined,
    '',
    'bad URL',
    'http://example.nadare.jp',
    'https://example.invalid',
    'https://user@example.nadare.jp',
  ]) {
    assert.equal(await relayAvalanche({ JAN_RATINGS_URL: value }, 'ratings', ['demo']), null);
  }
  assert.equal(await relayAvalanche(env, 'other' as 'areas'), null);
  assert.equal(await relayAvalanche(env, 'ratings'), null);
  assert.equal(await relayAvalanche(env, 'ratings', []), null);
  assert.equal(fetch.mock.callCount(), 0);
  for (const source of ['ratings', 'areas'] as const) {
    assert.deepEqual(await relayAvalanche(env, source, source === 'ratings' ? ['demo'] : undefined), sample[source]);
    const [, init] = fetch.mock.calls.at(-1)!.arguments;
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('the private Worker discards errors and oversized data without propagating URLs or payloads', async (t) => {
  const env = {
    JAN_RATINGS_URL: 'https://example.nadare.jp/first/private',
    JAN_AREAS_URL: 'https://example.nadare.jp/second/private',
  };
  const logs = (['log', 'warn', 'error'] as const).map((key) => t.mock.method(console, key, () => {}));
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error(env.JAN_RATINGS_URL);
  });
  assert.equal(await relayAvalanche(env, 'ratings', ['demo']), null);
  for (const response of [
    Response.redirect(env.JAN_AREAS_URL),
    Response.json(sample.ratings, { status: 503 }),
    new Response(env.JAN_RATINGS_URL),
    new Response(null),
    Response.json({ value: 'x'.repeat(128 * 1024) }),
  ]) {
    fetch.mock.mockImplementationOnce(async () => response);
    assert.equal(await relayAvalanche(env, 'ratings', ['demo']), null);
  }
  fetch.mock.mockImplementationOnce(async () => Response.json({ value: 'x'.repeat(2 * 1024 * 1024) }));
  assert.equal(await relayAvalanche(env, 'areas'), null);
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test('JAN ratings keep the published bands, colors and bilingual names, including No Rating', async () => {
  assert.deepEqual(await ratings(avalancheEnv(now), now), sample.ratings);
  const wrapped = { regions: [{ ...region, avalanche_information: { ...bulletin, other: 'not for redistribution' } }] };
  assert.deepEqual(await ratings(provider(wrapped), now), sample.ratings);
  const levels = [null, 1, 2, 3, 4, 5];
  assert.deepEqual(
    levels.map((level) => levelName(level, 'ja')),
    ['評価なし', '低い', '留意', '警戒', '高い', '極めて高い'],
  );
  assert.deepEqual(
    levels.map((level) => levelName(level, 'en')),
    ['No Rating', 'Low', 'Moderate', 'Considerable', 'High', 'Extreme'],
  );
  assert.throws(() => levelName(0, 'ja'), RangeError);
});

test('JAN stops showing ratings at 22:00 JST and distinguishes missing bulletins from outages', async () => {
  const env = avalancheEnv(now);
  const expires = Date.parse(bulletin.expires_at);
  assert.deepEqual(await ratings(env, expires - 1), sample.ratings);
  const without = [{ ...region, avalanche_information: null }];
  assert.deepEqual(await ratings(env, expires), without);
  assert.deepEqual(await ratings(env, expires + 12 * 3600000), without);
  assert.deepEqual(await ratings(provider(without), now), without);
  const unavailable = {
    HEARTBEAT: {
      avalanche: async () => {
        throw new Error('offline');
      },
    },
  } as unknown as Env;
  assert.equal(await ratings(unavailable, now), null);
  assert.equal(await areas(unavailable), null);
});

test('a bulletin delivered before its issue time is withheld without hiding other regions', async () => {
  const issued = Date.parse(bulletin.announced_at);
  const early = { ...region, code: 'early' };
  const other = {
    ...region,
    avalanche_information: { ...bulletin, announced_at: bulletin.announced_at.replace('T07', 'T06') },
  };
  const env = provider([early, other]);
  assert.deepEqual(await ratings(env, issued - 1), [{ ...early, avalanche_information: null }, other]);
  assert.deepEqual(await ratings(env, issued), [early, other]);
  for (const invalid of [
    { expires_at: '2026-12-24T23:00:00+09:00' },
    { url_ja: 'http://nadare.jp/example' },
    { alpine: { level: 0, color: '#ffffff' } },
  ]) {
    const malformed = { ...early, avalanche_information: { ...bulletin, ...invalid } };
    assert.equal(await ratings(provider([malformed, other]), issued - 1), null);
  }
});

test('invalid dates, links, colors, levels, missing fields and ambiguous codes fail closed', async () => {
  for (const invalid of [
    { announced_at: '2026-02-29T07:00:00+09:00' },
    { expires_at: '2026-12-24T23:00:00+09:00' },
    { expires_at: '2026-12-25T22:00:00+09:00' },
    { url_en: 'https://nadare.jp.example.invalid/' },
    { url_ja: 'http://nadare.jp/example' },
    { alpine: { level: 0, color: '#ffffff' } },
    { treeline: { level: 3, color: '#fff200' } },
    { below_treeline: { level: null, color: '#50b848' } },
    { alpine: null },
  ]) {
    assert.equal(
      await ratings(provider([{ ...region, avalanche_information: { ...bulletin, ...invalid } }]), now),
      null,
    );
  }
  for (const invalid of [
    null,
    [],
    [region, region],
    [{ ...region, name_en: '' }],
    [{ ...region, avalanche_information: undefined }],
  ]) {
    assert.equal(await ratings(provider(invalid), now), null);
  }
});

test('boundaries keep Polygon and MultiPolygon rings and reject malformed or incomplete collections', async () => {
  const { geometry, properties } = feature;
  const multi = { type: 'MultiPolygon', coordinates: [geometry.coordinates] };
  assert.deepEqual(await areas(avalancheEnv(now)), [{ code: properties.code, geometry }]);
  const withGeometry = (override: unknown) =>
    provider({ ...sample.areas, features: [{ ...feature, geometry: override }] });
  assert.deepEqual(await areas(withGeometry(multi)), [{ code: properties.code, geometry: multi }]);
  for (const invalid of [
    undefined,
    { type: 'Point', coordinates: [137, 36] },
    { type: 'MultiPolygon', coordinates: [] },
    { type: 'Polygon', coordinates: [geometry.coordinates[0].slice(1)] },
    {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [0, 1],
          [0, 2],
          [0, 0],
        ],
      ],
    },
    {
      type: 'Polygon',
      coordinates: [
        [
          [180, 0],
          [181, 1],
          [179, 2],
          [180, 0],
        ],
      ],
    },
  ]) {
    assert.equal(await areas(withGeometry(invalid)), null);
  }
  assert.equal(await areas(provider({ ...sample.areas, features: [feature, null] })), null);
});
