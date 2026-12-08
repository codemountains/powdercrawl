import assert from 'node:assert/strict';
import test from 'node:test';
import type { ObsdlHour, ObsdlReading } from '@powdercrawl/snow-data/jma/obsdl';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { database } from './support/database.ts';

test('station weather uses each element’s own last value and matches CSV hours to the snow records', async (t) => {
  const db = await database(t);
  const id = '48141';
  const day = Date.parse('2026-12-07T00:00:00+09:00');
  const now = day + DAY + HOUR + 55 * 60_000;
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  const cell = (value: number | null, quality = 8): ObsdlReading => ({ value, quality, homogeneity: 1 });
  const emptyDay = (): ObsdlHour[] =>
    Array.from({ length: 24 }, () => ({
      weather: cell(null, 0),
      relativeHumidity: cell(null, 1),
      sunshineDuration: cell(null),
    }));
  const older = emptyDay();
  older[23].weather = cell(12);
  const newer = emptyDay();
  newer[21].sunshineDuration = { ...cell(0, 4), noPhenomenon: 1 };
  newer[23].relativeHumidity = cell(86);
  for (const [date, cells] of [
    [day - DAY, older],
    [day, newer],
  ] as const) {
    await db.batch([
      db.prepare('INSERT INTO obsdl_days VALUES (?,?,?,?,?)').bind(date, 'sample.csv', 'test', now, now),
      db.prepare('INSERT INTO obsdl_station_days VALUES (?,?,?)').bind(id, date, JSON.stringify(cells)),
    ]);
  }
  const midnight = day + DAY;
  const stamp = (time: number) => new Date(time).toISOString();
  await db
    .prepare(`INSERT INTO hourly_snowfall(station_id,observed_at,value,quality,state,fetched_at,published_at)
    VALUES (?,?,3,0,'observed',?,?)`)
    .bind(id, midnight, now, now)
    .run();

  const latest = (await data.latest(id))!.observation.historicalWeather!;
  assert.equal(latest.qualitySystem, 'jma_csv');
  assert.equal(latest.latestCollectedReportingDate, '2026-12-07');
  assert.deepEqual([latest.weather.value, latest.weather.label, latest.weather.observedAt], [12, '雪', stamp(day)]);
  assert.deepEqual(
    [latest.relativeHumidity.value, latest.relativeHumidity.unit, latest.relativeHumidity.observedAt],
    [86, '%', stamp(midnight)],
  );
  assert.deepEqual(latest.sunshineDuration, {
    value: 0,
    unit: 'h',
    quality: 4,
    state: 'observed',
    homogeneity: 1,
    noPhenomenon: 1,
    observedAt: stamp(midnight - 2 * HOUR),
  });

  const history = (await data.history(id, 4))!;
  const [sun, blank, closing, today] = history.observations;
  assert.equal(sun.historicalWeather?.sunshineDuration.value, 0);
  assert.equal(blank.historicalWeather?.weather.state, 'not_observed');
  assert.equal(blank.historicalWeather?.relativeHumidity.state, 'missing');
  assert.equal(blank.historicalWeather?.relativeHumidity.quality, 1);
  assert.equal(blank.historicalWeather?.sunshineDuration.value, null);
  assert.equal(blank.historicalWeather?.sunshineDuration.quality, 8);
  assert.equal(closing.snowfall1h.value, 3);
  assert.ok(!Object.hasOwn(closing.historicalWeather!, 'latestCollectedReportingDate'));
  assert.deepEqual(closing.historicalWeather?.relativeHumidity, latest.relativeHumidity);
  assert.equal(closing.observedAt, latest.relativeHumidity.observedAt);
  assert.equal(closing.historicalWeather?.weather.value, null);
  assert.equal(today.historicalWeather?.relativeHumidity.state, 'pending');
  assert.equal(today.historicalWeather?.relativeHumidity.observedAt, null);
  assert.deepEqual([history.availableFrom, history.availableTo], [sun.observedAt, closing.observedAt]);

  // The retry deadline for the reporting day ending at the next midnight is 05:50 JST the day after.
  const dueAt = midnight + DAY + 5 * HOUR + 50 * 60_000;
  const states = async (time: number) =>
    (await new SnowData(db, 'https://powder.example', 'ja', time).history(id, 48))!.observations
      .filter((row) => row.observedAt === stamp(midnight + HOUR))
      .map((row) => row.historicalWeather?.weather.state);
  assert.deepEqual(await states(dueAt - 1), ['pending']);
  assert.deepEqual(await states(dueAt), ['not_collected']);

  const atMidnight = new SnowData(db, 'https://powder.example', 'ja', midnight + 1000);
  assert.equal((await atMidnight.history(id, 1))?.observations[0].observedAt, stamp(midnight));
  assert.equal(
    (await atMidnight.latest(id))?.observation.historicalWeather?.latestCollectedReportingDate,
    '2026-12-07',
  );

  const expired = new SnowData(db, 'https://powder.example', 'ja', day + 14 * DAY);
  const last = (await expired.latest(id))!.observation.historicalWeather!;
  assert.equal(last.weather.value, null);
  assert.equal(last.weather.observedAt, null);
  assert.equal(last.weather.state, 'not_observed');
  assert.equal(last.relativeHumidity.value, 86);
  const afterRetention = new SnowData(db, 'https://powder.example', 'ja', midnight + 14 * DAY);
  assert.equal((await afterRetention.latest(id))?.observation.historicalWeather?.latestCollectedReportingDate, null);

  const uncollected = (await data.latest('14163'))!.observation.historicalWeather!;
  assert.equal(uncollected.latestCollectedReportingDate, null);
  assert.equal(uncollected.weather.state, 'not_collected');
  assert.equal(uncollected.weather.label, null);
  assert.equal((await data.latest('50066'))?.observation.historicalWeather, undefined);
  assert.equal((await data.history('50066', 1))?.observations[0].historicalWeather, undefined);

  // A backfill can skip a day and still collect a newer CSV in which all the station's readings are blank.
  const nextDay = day + 2 * DAY;
  await db.batch([
    db.prepare('INSERT INTO obsdl_days VALUES (?,?,?,?,?)').bind(nextDay, 'empty.csv', 'test', now, now),
    db.prepare('INSERT INTO obsdl_station_days VALUES (?,?,?)').bind(id, nextDay, JSON.stringify(emptyDay())),
  ]);
  const updated = new SnowData(db, 'https://powder.example', 'ja', nextDay + DAY);
  const missingDay = (await updated.latest(id))!.observation.historicalWeather!;
  assert.equal(missingDay.latestCollectedReportingDate, '2026-12-09');
  assert.equal(missingDay.relativeHumidity.observedAt, latest.relativeHumidity.observedAt);
});
