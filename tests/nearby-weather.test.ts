import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { database } from './support/database.ts';

test('nearby weather matches actual CSV hours before applying the result limit', async (t) => {
  const db = await database(t);
  const day = Date.parse('2026-12-07T00:00:00+09:00');
  const data = new SnowData(db, 'https://powder.example', 'ja', day + DAY + HOUR);
  const location = { latitude: 36.698, longitude: 137.862, radiusKm: 50, limit: 1 };
  const insert = db.prepare('INSERT INTO obsdl_station_days VALUES (?,?,?)');
  const samples = (entries: Record<number, [number, number]>) =>
    JSON.stringify(
      Array.from({ length: 24 }, (_, index) => ({
        weather: { value: entries[index + 1]?.[0] ?? null, quality: entries[index + 1]?.[1] ?? 0, homogeneity: 1 },
      })),
    );
  await db.batch([
    db.prepare('INSERT INTO obsdl_days VALUES (?,?,?,?,?)').bind(day, 'raw', 'a', day, day),
    db.prepare('INSERT INTO obsdl_days VALUES (?,?,?,?,?)').bind(day - DAY, 'previous', 'b', day, day),
    insert.bind('48141', day, samples({ 20: [10, 8] })), // Hakuba, outside the requested hours.
    insert.bind('48097', day, samples({})), // Otari, no weather.
    insert.bind('48156', day, samples({ 21: [10, 8], 24: [12, 5] })), // Nagano.
    insert.bind('48156', day - DAY, samples({ 24: [4, 8] })),
  ]);
  const from = '2026-12-07T21:00',
    to = '2026-12-08T00:00';
  const result = await data.nearby({ ...location, weatherFromJst: from, weatherToJst: to });
  assert.equal(result.total, 1);
  assert.equal(result.stations[0].station.id, '48156');
  assert.deepEqual(result.stations[0].weatherMatch, {
    reportedHours: 2,
    latest: { value: 12, label: '雪', quality: 5, observedAt: new Date(day + DAY).toISOString() },
  });
  assert.equal(result.weatherWindow?.requestedHours, 4);
  assert.equal(new URL(result.url).searchParams.get('weather_to_jst'), to);
  const single = await data.nearby({ ...location, weatherFromJst: to, element: 'snow_depth' });
  assert.equal(single.weatherWindow?.requestedHours, 1);
  assert.equal(single.stations[0].weatherMatch?.reportedHours, 1);
  const acrossDays = await data.nearby({ ...location, weatherFromJst: '2026-12-07T00:00', weatherToJst: to });
  assert.equal(acrossDays.total, 2);
  assert.equal(acrossDays.stations.length, 1);
  assert.equal(acrossDays.stations[0].station.id, '48141');
  const farther = await data.nearby({ ...location, limit: 2, weatherFromJst: '2026-12-07T00:00', weatherToJst: to });
  assert.equal(farther.stations[1].weatherMatch?.reportedHours, 3);
  const empty = await data.nearby({ ...location, weatherFromJst: '2026-12-07T23:00' });
  assert.equal(empty.total, 0);
  assert.equal(empty.weatherWindow?.requestedHours, 1);
  assert.equal((await data.nearby({ ...location, radiusKm: 1, weatherFromJst: from })).total, 0);
  assert.equal((await data.nearby({ ...location, element: 'snow_depth' })).stations[0].weatherMatch, undefined);
  for (const filter of [
    { weatherFromJst: '' },
    { weatherFromJst: '2026-12-07T21:20' },
    { weatherFromJst: '2026-11-31T00:00' },
    { weatherFromJst: '2026-12-08T02:00' },
    { weatherFromJst: '2026-11-24T01:00' },
    { weatherFromJst: to, weatherToJst: from },
    { weatherToJst: to },
    { weatherFromJst: from, element: 'wind' as const },
  ])
    await assert.rejects(data.nearby({ ...location, ...filter }), RangeError);
});
