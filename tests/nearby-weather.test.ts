import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { database } from './support/database.ts';

test('nearby weather matches reported AMeDAS codes before applying the result limit', async (t) => {
  const db = await database(t);
  const day = Date.parse('2026-12-07T00:00:00+09:00');
  const data = new SnowData(db, 'https://powder.example', 'ja', day + DAY + HOUR);
  const location = { latitude: 36.698, longitude: 137.862, radiusKm: 50, limit: 1 };
  for (const element of [undefined, 'temperature', 'wind'] as const) {
    const before = data.rowsRead;
    assert.ok((await data.nearby({ ...location, element })).total > 0);
    const reads = data.rowsRead - before;
    assert.ok(reads < 500, `nearby ${element ?? 'stations'} scanned ${reads} rows`);
  }
  // Weather code and AQC by station: Hakuba (48141), Nagano (48156). Otari (48097) reports no weather.
  const codes: Record<string, Record<string, [number | null, number]>> = {
    '2026-12-07T00:00': { '48156': [4, 0] },
    '2026-12-07T20:00': { '48141': [10, 0] },
    '2026-12-07T21:00': { '48156': [7, 0] },
    '2026-12-07T22:00': { '48156': [null, 6] },
    '2026-12-07T23:00': { '48156': [30, 0] },
    '2026-12-08T00:00': { '48156': [10, 1] },
  };
  await db.batch(
    Object.entries(codes).map(([time, stations]) => {
      const hour = Date.parse(time + ':00+09:00');
      const readings = { '48097': [1, 0] } as Record<string, (number | null)[]>;
      for (const [id, code] of Object.entries(stations)) readings[id] = [-1, 0, 2, 0, 1, 0, 90, 0, 0, 0, ...code];
      return db
        .prepare("INSERT INTO hourly_weather VALUES ('48',?,?,?,?)")
        .bind(hour, JSON.stringify(readings), hour, hour);
    }),
  );
  const from = '2026-12-07T21:00',
    to = '2026-12-08T00:00';
  const result = await data.nearby({ ...location, weatherFromJst: from, weatherToJst: to });
  assert.equal(result.total, 1);
  assert.equal(result.stations[0].station.id, '48156');
  assert.deepEqual(result.stations[0].weatherMatch, {
    reportedHours: 2,
    latest: {
      value: 10,
      label: '雪',
      quality: 1,
      observedAt: jstTimestamp(day + DAY),
      sourceUrl: 'https://www.jma.go.jp/bosai/amedas/data/map/20261208000000.json',
    },
  });
  assert.deepEqual(result.weatherWindow, {
    from: jstTimestamp(day + 21 * HOUR),
    to: jstTimestamp(day + DAY),
    requestedHours: 4,
  });
  assert.equal(new URL(result.url).searchParams.get('weather_to_jst'), to);
  // The returned window reads the same hours again, and the citation keeps the short JST hours.
  const window = result.weatherWindow;
  assert.ok(window);
  assert.deepEqual(await data.nearby({ ...location, weatherFromJst: window.from, weatherToJst: window.to }), result);
  const single = await data.nearby({ ...location, weatherFromJst: to, element: 'snow_depth' });
  assert.equal(single.weatherWindow?.requestedHours, 1);
  assert.equal(single.stations[0].weatherMatch?.reportedHours, 1);
  const wind = await data.nearby({ ...location, weatherFromJst: to, element: 'wind' });
  assert.equal(wind.stations[0].station.id, '48156');
  const acrossDays = await data.nearby({ ...location, weatherFromJst: '2026-12-07T00:00', weatherToJst: to });
  assert.equal(acrossDays.total, 2);
  assert.equal(acrossDays.stations.length, 1);
  assert.equal(acrossDays.stations[0].station.id, '48141');
  const farther = await data.nearby({ ...location, limit: 2, weatherFromJst: '2026-12-07T00:00', weatherToJst: to });
  assert.equal(farther.stations[1].weatherMatch?.reportedHours, 3);
  const english = new SnowData(db, 'https://powder.example', 'en', day + DAY + HOUR);
  assert.equal(
    (await english.nearby({ ...location, weatherFromJst: from })).stations[0].weatherMatch?.latest.label,
    'Rain',
  );
  // Neither a missing reading nor code 30 (unknown) reports weather.
  for (const hour of ['2026-12-07T22:00', '2026-12-07T23:00']) {
    const empty = await data.nearby({ ...location, weatherFromJst: hour });
    assert.equal(empty.total, 0);
    assert.equal(empty.weatherWindow?.requestedHours, 1);
  }
  assert.equal((await data.nearby({ ...location, radiusKm: 1, weatherFromJst: from })).total, 0);
  assert.equal((await data.nearby({ ...location, element: 'snow_depth' })).stations[0].weatherMatch, undefined);
  for (const filter of [
    { weatherFromJst: '' },
    { weatherFromJst: '2026-12-07T21:20' },
    { weatherFromJst: '2026-11-31T00:00' },
    { weatherFromJst: '2026-12-07T24:00:00+09:00' },
    { weatherFromJst: '2026-12-08T02:00' },
    { weatherFromJst: '2026-11-24T01:00' },
    { weatherFromJst: to, weatherToJst: from },
    { weatherToJst: to },
  ])
    await assert.rejects(data.nearby({ ...location, ...filter }), RangeError);
});
