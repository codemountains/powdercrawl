import assert from 'node:assert/strict';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { SnowData, snowfallHours } from '@powdercrawl/snow-data/query';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { masterSource } from '@powdercrawl/snow-data/stations/master';
import { applyMigrations } from './support/migrations.mjs';

test('official snowfall periods and station read queries', async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await applyMigrations(db);
  const hour = Date.parse('2026-12-01T10:00:00+09:00');
  const data = (now = hour + HOUR / 2) => new SnowData(db, 'https://snow.example', 'en', now);
  const first = '48141', second = '48156', legacy = '11016', empty = '20356';
  const insert = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h,snowfall_24h_quality,
    snowfall_24h_status,extras,fetched_at,published_at) VALUES (?,?,?,?,?,3,8,'observed',?,?,?)`);
  const extra = (values: number[], quality = 8) => JSON.stringify({ sndall: values.flatMap(v => [v, quality, 100, 8]) });
  const row = (id: string, offset: number, depth: number | null, quality: number, state: string, extras = '{}') =>
    insert.bind(id, hour + offset * HOUR, depth, quality, state, extras, hour, hour);
  await db.batch([
    row(first, -3, 0, 5, 'observed'), row(first, -2, 100, 4, 'observed'), row(first, -1, null, 8, 'no_phenomenon'),
    row(first, 0, 6, 8, 'observed', extra([0, 1, 2, 3, 4, 5])),
    row(second, 0, 1, 8, 'observed', extra([0, 2, 3, 3, 5, 10], 5)),
    row(legacy, 0, 2, 8, 'observed'), row(empty, -1, 80, 8, 'observed'),
  ]);

  await t.test('latest and rankings use the current fields for each period and preserve legacy 24-hour rows', async () => {
    const latest = await data().latest(first);
    assert.deepEqual(latest?.observation.snowfallPeriods.map(p => [p.hours, p.value, p.quality]),
      snowfallHours.map((p, i) => [p, i, 8]));
    assert.deepEqual((await data().latest(legacy))?.observation.snowfallPeriods.map(p => p.value), [null, null, null, 3, null, null]);
    const tied = await data().rankings({ hours: 3 });
    assert.equal(tied.ageMinutes, 30);
    assert.deepEqual(tied.rows.map(r => [r.rank, r.station.id, r.reading.value, r.reading.quality]),
      [[1, first, 0, 8], [1, second, 0, 5]]);
    assert.equal(tied.eligible, 2);
    assert.ok(tied.rows.every(r => r.observation.snowfall24h.value === 3));
    assert.match(tied.url, /\/en\/rankings\/snowfall\/3h$/);
    assert.deepEqual((await data().rankings()).rows.map(r => r.reading.value), [3, 3, 3]);
    assert.equal((await data(hour + 2 * HOUR + 1).rankings({ hours: 3 })).eligible, 0);
    await assert.rejects(data().rankings({ hours: 168 as 3 }), RangeError);
  });

  await t.test('comparison uses a common hour, keeps missing observations and reports unknown IDs', async () => {
    const compared = await data().compare([second, empty, first, '00000'], 72);
    assert.deepEqual(compared.rows.map(r => [r.station.id, r.snowfall.value, r.observation.observedAt]),
      [[second, 10, compared.observedAt], [empty, null, compared.observedAt], [first, 5, compared.observedAt]]);
    assert.deepEqual(compared.missingStationIds, ['00000']);
    assert.equal(compared.ageMinutes, 30);
    assert.deepEqual(compared.rows.map(row => row.observation.ageMinutes), [30, null, 30]);
    assert.equal(compared.rows[1].observation.snowDepth.value, null);
    assert.equal(new URL(compared.url).searchParams.get('station_ids'), [second, empty, first, '00000'].join(','));
    await assert.rejects(data().compare([first, first]), RangeError);
    await assert.rejects(data().compare([first]), RangeError);
  });

  await t.test('statistics count requested hours, retaining 0 and excluding missing, phenomenon and poor quality', async () => {
    const stats = await data().statistics(first, 6);
    assert.deepEqual(stats?.snowDepth, { min: 0, max: 6, mean: 3, validCount: 2, expectedCount: 6,
      coverage: 2 / 6, quasiNormalCount: 1 });
    assert.equal(stats?.start, new Date(hour - 5 * HOUR).toISOString());
    assert.equal(stats?.end, new Date(hour).toISOString());
    assert.equal(stats?.lastValidObservedAt, stats?.end);
    assert.equal(stats?.ageMinutes, 30);
    assert.equal(stats?.freshness, 'fresh');
    assert.equal(stats?.historyUrl, (await data().history(first, 6))?.url);
    const emptyWindow = await data().statistics(empty, 1);
    assert.equal(emptyWindow?.freshness, 'missing');
    assert.equal(emptyWindow?.snowDepth.mean, null);
    assert.equal(emptyWindow?.lastValidObservedAt, null);
    assert.equal(emptyWindow?.ageMinutes, null);
    const older = await data().statistics(empty, 2);
    assert.equal(older?.lastValidObservedAt, new Date(hour - HOUR).toISOString());
    assert.equal(older?.ageMinutes, 90);
    assert.equal((await data().statistics(first))?.snowDepth.expectedCount, 168);
    assert.equal(await data().statistics('00000', 1), null);
    await assert.rejects(data().statistics(first, 337), RangeError);
    const atBoundary = await data(hour + 336 * HOUR).statistics(first, 336);
    assert.equal(atBoundary?.snowDepth.validCount, 0);
  });

  await t.test('combined filters apply to valid readings of the chosen metric at the same hour', async () => {
    const found = await data().searchObservations({ region: '長野県', hours: 6, minElevation: 418,
      maxElevation: 703, minSnowDepth: 1, maxSnowDepth: 6, minSnowfall: 1, maxSnowfall: 2, limit: 1 });
    assert.equal(found.total, 2);
    assert.equal(found.ageMinutes, 30);
    assert.deepEqual(found.rows.map(r => r.station.id), [second]);
    assert.equal(new URL(found.url).searchParams.get('period_hours'), '6');
    assert.equal(new URL(found.url).searchParams.get('region'), 'nagano');
    const onlyDepth = await data().searchObservations({ sort: 'snow_depth', order: 'asc', hours: 6 });
    assert.deepEqual(onlyDepth.rows.map(r => r.station.id), [second, legacy, first]);
    const validZero = await data().searchObservations({ hours: 3, maxSnowfall: 0 });
    assert.deepEqual(validZero.rows.map(r => r.station.id), [first, second]);
    assert.equal((await data(hour + 2 * HOUR + 1).searchObservations()).total, 0);
    await assert.rejects(data().searchObservations({ minElevation: 3, maxElevation: 2 }), RangeError);
    await assert.rejects(data().searchObservations({ minSnowDepth: -1 }), RangeError);
  });

  await t.test('hourly ages follow each source and omit unavailable readings', async () => {
    const next = hour + HOUR;
    await db.batch([
      db.prepare('INSERT INTO hourly_snowfall_ingests VALUES (?,?,?,?)').bind(next, 'source', 'digest', next),
      db.prepare("INSERT INTO hourly_snowfall VALUES (?,?,0,0,'observed',?,?)").bind(first, next, next, next),
    ]);
    const at1151 = data(hour + 111 * 60_000 + 59_999);
    const latest = await at1151.latest(first);
    assert.equal(latest?.observation.ageMinutes, 111);
    assert.equal(latest?.observation.snowfall1h.ageMinutes, 51);
    const history = await at1151.history(first, 2);
    assert.deepEqual(history?.observations.map(o => [o.ageMinutes, o.snowfall1h.ageMinutes]), [[111, null], [null, 51]]);
    assert.equal((await data(hour + 112 * 60_000).latest(first))?.observation.ageMinutes, 112);
    const afterMidnight = data(Date.parse('2026-12-02T00:01:00+09:00'));
    assert.equal((await afterMidnight.latest(first))?.observation.ageMinutes, 14 * 60 + 1);
  });

  await t.test('nearby filters by great-circle distance before limiting, including across the date line', async () => {
    await db.prepare("UPDATE stations SET latitude=-55,longitude=179.99 WHERE id IN (?,?)").bind(first, second).run();
    const result = await data().nearby({ latitude: -55, longitude: -179.99, radiusKm: 2, limit: 1 });
    assert.equal(result.total, 2);
    assert.deepEqual(result.stations.map(s => s.station.id), [first]);
    assert.equal(result.stations[0].distanceKm, 1.276);
    assert.equal(result.source, masterSource);
    assert.equal((await data().nearby({ latitude: -55, longitude: -179.99, radiusKm: 1 })).total, 0);
    for (const args of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 },
      { latitude: 0, longitude: 0, radiusKm: 0 }, { latitude: 0, longitude: 0, radiusKm: 201 }]) {
      await assert.rejects(data().nearby(args), RangeError);
    }
  });
});
