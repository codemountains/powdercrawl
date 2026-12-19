import assert from 'node:assert/strict';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { database } from './support/database.ts';

test('weather history preserves separate sources, partial quality, midnight and station capabilities', async (t) => {
  const db = await database(t);
  const midnight = Date.parse('2026-12-06T00:00:00+09:00');
  const next = midnight + HOUR;
  const data = new SnowData(db, 'https://powder.example', 'ja', next + 59 * 60_000);
  const id = '48141';
  const extrema = {
    mntemsadext: [-2, 5, 6, 48, 8],
    mxwsp: [2.4, 8, '北北東', 8, 12, 59, 8],
    gust: [5.2, 8, '', 1, 24, 0, 8],
  };
  await db.batch([
    db.prepare('UPDATE weather_start SET first_hour=? WHERE id=1').bind(midnight),
    db
      .prepare(`INSERT INTO observations
      (station_id,observed_at,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
      VALUES (?,?,'missing','missing',?,?,?)`)
      .bind(id, midnight, JSON.stringify(extrema), midnight, midnight),
    db
      .prepare('INSERT INTO hourly_weather VALUES (?,?,?,?,?)')
      .bind('48', next, JSON.stringify({ [id]: [-1.2, 0, 0, 6, 0, 0] }), next, next),
    db
      .prepare('INSERT INTO hourly_weather VALUES (?,?,?,?,?)')
      .bind('50', next, '{"50066":[0,1,null,null,null,null]}', next, next),
    db
      .prepare('INSERT INTO hourly_weather VALUES (?,?,?,?,?)')
      .bind('48', midnight, JSON.stringify({ [id]: [0, 0, 0, 0, 0.1, 0] }), midnight, midnight),
  ]);
  const latest = (await data.latest(id))!.observation;
  assert.equal(latest.weather?.observedAt, jstTimestamp(next));
  assert.equal(latest.weather?.temperature?.value, -1.2);
  assert.equal(latest.weather?.windSpeed?.value, 0);
  assert.equal(latest.weather?.windDirection?.value, null);
  assert.equal(latest.weather?.windDirection?.quality, 6);
  assert.equal(latest.dayExtremes?.reportingDate, '2026-12-05');
  assert.equal(latest.dayExtremes?.asOf, jstTimestamp(midnight));
  assert.equal(latest.dayExtremes?.temperatureMin?.value, -2);
  assert.equal(latest.dayExtremes?.windMax?.direction, 'NNE');
  assert.equal(latest.dayExtremes?.gustMax?.occurredAt, jstTimestamp(midnight));
  assert.equal(latest.dayExtremes?.gustMax?.value, 5.2);
  assert.equal(latest.dayExtremes?.gustMax?.direction, null);
  const history = (await data.history(id, 2))!.observations;
  assert.equal(history[0].weather?.windDirection?.value, 'calm');
  assert.deepEqual(history[0].dayExtremes, latest.dayExtremes);
  assert.equal(history[1].dayExtremes?.gustMax?.value, null);
  assert.deepEqual(history[1].weather, latest.weather);
  const fuji = (await data.latest('50066'))!.observation;
  assert.equal(fuji.weather?.temperature?.value, 0);
  assert.equal(fuji.weather?.windSpeed, undefined);
  assert.equal(fuji.dayExtremes?.temperatureMin?.value, null);
  const fujiHistory = (await data.history('50066', 3))!.observations;
  assert.equal(fujiHistory[0].weather, undefined);
  assert.equal(fujiHistory[0].dayExtremes, undefined);
  assert.equal(fujiHistory[1].weather?.temperature?.state, 'missing');
  assert.equal(fujiHistory[2].fetchedAt, fujiHistory[2].weather?.fetchedAt);
  assert.equal(fujiHistory[2].publishedAt, fujiHistory[2].weather?.publishedAt);
  assert.equal((await data.history('12066', 1))!.observations[0].weather, undefined);
});

test('weather stations add humidity, sunshine, present weather and visibility from the same map', async (t) => {
  const db = await database(t);
  const hour = Date.parse('2026-12-06T01:00:00+09:00');
  const previous = hour - HOUR;
  const id = '14163';
  const english = new SnowData(db, 'https://powder.example', 'en', hour + 59 * 60_000);
  const row = (time: number, cells: (number | null)[]) =>
    db
      .prepare('INSERT INTO hourly_weather VALUES (?,?,?,?,?)')
      .bind('14', time, JSON.stringify({ [id]: cells }), time, time);
  await db.batch([
    db.prepare('UPDATE weather_start SET first_hour=? WHERE id=1').bind(previous),
    db
      .prepare(`INSERT INTO observations
      (station_id,observed_at,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
      VALUES (?,?,'missing','missing','{}',?,?)`)
      .bind(id, hour, hour, hour),
    row(hour, [-3.1, 0, 16, 0, 2.5, 0, 87, 0, 0, 0, 10, 1, 6250, 4]),
    // The station stopped reporting visibility, so the stored cells end at the weather code.
    row(previous, [-3, 0, 16, 0, 2, 0, null, 6, null, 5, 30, 0]),
  ]);
  const weather = (await english.latest(id))!.observation.weather!;
  assert.equal(weather.sourceUrl, 'https://www.jma.go.jp/bosai/amedas/data/map/20261206010000.json');
  assert.deepEqual(weather.relativeHumidity, { value: 87, unit: '%', quality: 0, state: 'observed' });
  assert.deepEqual(weather.sunshineDuration, { value: 0, unit: 'h', quality: 0, state: 'observed' });
  assert.deepEqual(weather.presentWeather, { value: 10, unit: 'code', quality: 1, state: 'observed', label: 'Snow' });
  assert.deepEqual(weather.visibility, { value: 6250, unit: 'm', quality: 4, state: 'observed' });
  const japanese = new SnowData(db, 'https://powder.example', 'ja', hour + 59 * 60_000);
  assert.equal((await japanese.latest(id))!.observation.weather?.presentWeather?.label, '雪');
  const [earlier] = (await english.history(id, 2))!.observations;
  assert.equal(earlier.observedAt, jstTimestamp(previous));
  assert.deepEqual(earlier.weather?.relativeHumidity, { value: null, unit: '%', quality: 6, state: 'missing' });
  assert.deepEqual(earlier.weather?.sunshineDuration, { value: null, unit: 'h', quality: 5, state: 'missing' });
  // JMA labels code 30 unknown weather, so the hour reports no weather.
  assert.deepEqual(earlier.weather?.presentWeather, {
    value: null,
    unit: 'code',
    quality: 0,
    state: 'missing',
    label: null,
  });
  assert.equal(earlier.weather?.visibility, undefined);
});
