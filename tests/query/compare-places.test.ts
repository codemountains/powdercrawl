import assert from 'node:assert/strict';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { resolvePlace, SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { distanceKm } from '../../packages/snow-data/src/query/discovery.ts';
import { database } from '../support/database.ts';

const origin = 'https://powder.example';
const hour = Date.parse('2026-12-18T06:00:00+09:00');
const kagura = resolvePlace('ski-000008', 'en');
const base = resolvePlace('ski-000008', 'en', 'base');
const hakuba = resolvePlace('mountain-000465', 'en');
const happo = resolvePlace('ski-000360', 'en');

test('a mixed comparison keeps each point, reads shared stations once and separates hourly sums from rolling snow', async (t) => {
  const db = await database(t);
  const data = new SnowData(db, origin, 'en', hour + HOUR / 2);
  const row = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h,snowfall_24h_quality,
    snowfall_24h_status,extras,fetched_at,published_at) VALUES (?,?,?,5,'observed',3,8,'observed','{}',?,?)`);
  const hourly = db.prepare("INSERT INTO hourly_snowfall VALUES (?,?,?,?, 'observed',?,?)");
  await db.batch([
    row.bind('54841', hour, 0, hour, hour),
    row.bind('48141', hour - HOUR, 97, hour, hour),
    hourly.bind('54841', hour, 0, 1, hour, hour),
    hourly.bind('48141', hour, 8, 0, hour, hour),
    db
      .prepare(
        "INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?,'test','a',?)",
      )
      .bind(hour, hour),
  ]);
  const record = t.mock.method(data, 'record');
  const points = [resolvePlace('mountain-000319', 'en'), kagura, base, hakuba, happo];
  const window = { from: '2026-12-18T05:00', to: '2026-12-18T06:00' };
  const result = await data.comparePlaces(points, window);
  assert.deepEqual(
    record.mock.calls.map((call) => call.arguments[0]),
    ['nearby', 'snowfallTotals', 'compare'],
  );
  assert.deepEqual(
    result.places.map(({ stationId }) => stationId),
    ['54841', '54841', '54841', '48141', '48141'],
  );
  assert.deepEqual(
    result.places.map(({ point }) => point),
    ['summit', 'upper', 'base', 'summit', 'upper'],
  );
  assert.equal(result.places[4].estimated, true);
  assert.equal(result.observedAt, jstTimestamp(hour));
  assert.deepEqual(
    result.rows.map(({ station, observation, snowfall }) => [
      station.id,
      observation.snowDepth.value,
      observation.snowDepth.quality,
      snowfall.value,
    ]),
    [
      ['54841', 0, 5, 3],
      ['48141', null, null, null],
    ],
  );
  assert.equal(result.totalsError, null);
  assert.deepEqual(result.totals, await data.snowfallTotals({ stationIds: ['54841', '48141'], ...window }));
  assert.deepEqual(
    result.totals?.rows.map(({ station, snowfall }) => [station.id, snowfall.value, snowfall.quasiNormalCount]),
    [
      ['48141', 8, 0],
      ['54841', 0, 1],
    ],
  );
  for (const place of result.places) {
    const single = await data.nearbySnow({
      placeId: place.id,
      point: place.point === 'base' ? 'base' : undefined,
      limit: 1,
    });
    assert.equal(place.url, single.url);
    assert.equal(place.distanceKm, single.rows[0].distanceKm);
    assert.equal(place.stationId, single.rows[0].station.id);
  }
});

test('one station suffices and an unpublished sum does not prevent a comparison', async (t) => {
  const db = await database(t);
  const data = new SnowData(db, origin, 'en', hour + HOUR / 2);
  const shared = [kagura, resolvePlace('ski-000299', 'en'), resolvePlace('ski-000298', 'en')];
  const result = await data.comparePlaces(shared, { from: '2026-12-17T21:00', to: '2026-12-18T06:00' });
  assert.equal(result.totals, null);
  assert.match(result.totalsError!, /No hourly snowfall/);
  assert.deepEqual(
    result.rows.map(({ station }) => station.id),
    ['54841'],
  );
  assert.equal(result.observedAt, null);
  assert.equal(result.rows[0].snowfall.state, 'missing');
  const unavailable = await data.comparePlaces(shared, { from: '2026-12-18T06:00' });
  assert.match(unavailable.totalsError!, /before the latest published hour/);
  const limited = await data.comparePlaces(shared, { radiusKm: 10, hours: 6 });
  assert.deepEqual(
    limited.places.map(({ stationId }) => stationId),
    [null, null, '54841'],
  );
  assert.equal(limited.places[0].distanceKm, null);
  assert.equal(
    limited.places[2].url,
    origin + '/en/observations/nearby-snow?place_id=ski-000298&period_hours=6&radius_km=10&limit=1',
  );
  assert.equal(limited.totals, null);
  assert.equal(limited.totalsError, null);
});

test('station selection breaks ties by ID before rounding and never expands the requested radius', async (t) => {
  const db = await database(t);
  const data = new SnowData(db, origin, 'en', hour);
  await db.prepare("UPDATE stations SET latitude=36.76, longitude=137.76 WHERE id IN ('48141','48097')").run();
  const radiusKm = distanceKm(hakuba.latitude, hakuba.longitude, 36.76, 137.76);
  const points = [hakuba, happo];
  const at = await data.comparePlaces(points, { radiusKm });
  assert.deepEqual(
    at.places.map(({ stationId }) => stationId),
    ['48097', null],
  );
  const record = t.mock.method(data, 'record');
  const outside = await data.comparePlaces(points, { radiusKm: radiusKm - 0.000001, from: '2026-12-17T21:00' });
  assert.deepEqual(
    record.mock.calls.map((call) => call.arguments[0]),
    ['nearby'],
  );
  assert.deepEqual(outside.rows, []);
  assert.equal(outside.totals, null);
  assert.equal(outside.observedAt, null);
  for (const options of [
    { from: '2026-12-18T05:30' },
    { from: '2026-10-01T12:00' },
    { from: '2026-12-19T12:00' },
    { from: '2026-12-18T05:00', to: '2026-12-18T05:00' },
    { from: '2026-12-17T05:00', to: '2026-12-18T06:00' },
  ]) {
    await assert.rejects(data.comparePlaces(points, options), RangeError);
    await assert.rejects(data.comparePlaces(points, { ...options, radiusKm: radiusKm / 2 }), RangeError);
  }
  for (const radiusKm of [0, Infinity, 201]) await assert.rejects(data.comparePlaces(points, { radiusKm }), RangeError);
  await assert.rejects(data.comparePlaces([hakuba]), RangeError);
  await assert.rejects(data.comparePlaces([...points, ...points, ...points]), RangeError);
  await assert.rejects(data.comparePlaces([kagura, resolvePlace(kagura.id, 'en', 'upper')]), /distinct/);
  await assert.rejects(data.comparePlaces([hakuba, hakuba]), /distinct/);
});
