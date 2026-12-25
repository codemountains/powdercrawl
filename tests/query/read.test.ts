import assert from 'node:assert/strict';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData, snowfallHours } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { masterSource } from '@powdercrawl/snow-data/stations/master';
import { distanceKm } from '../../packages/snow-data/src/query/discovery.ts';
import { database } from '../support/database.ts';

test('retained numbers with unreportable quality stay out of readings and snow depth changes', async (t) => {
  const db = await database(t);
  const hour = Date.parse('2026-12-25T17:00:00+09:00');
  const day = Date.parse('2026-12-24T00:00:00+09:00');
  const data = new SnowData(db, 'https://snow.example', 'en', hour);
  const id = '48141';
  await db.batch([
    db
      .prepare("INSERT INTO observations VALUES (?, ?, 6, 8, 0, 8, 'observed', 'observed', '{}', ?, ?)")
      .bind(id, hour - 72 * HOUR, hour, hour),
    db
      .prepare("INSERT INTO observations VALUES (?, ?, 9, 99, 3, 99, 'missing', 'missing', ?, ?, ?)")
      .bind(id, hour, JSON.stringify({ sndall: [1, 99], preall: [2, 99, 2.5, 5] }), hour, hour),
    db.prepare("INSERT INTO hourly_snowfall VALUES (?, ?, 5, 99, 'missing', ?, ?)").bind(id, hour, hour, hour),
    db
      .prepare("INSERT INTO hourly_snowfall VALUES (?, ?, 0, 7, 'not_observed', ?, ?)")
      .bind(id, hour - HOUR, hour, hour),
    db
      .prepare("INSERT INTO daily_observations VALUES (?, ?, 5, 99, 'missing', 9, 99, 'missing', ?, ?, 'daily')")
      .bind(id, day, hour, hour),
    db
      .prepare(`INSERT INTO season_publication (id, end_date, digest, raw_key, fetched_at, published_at)
        VALUES (1, '2026-12-24', 'hash', 'raw', ?, ?)`)
      .bind(hour, hour),
    db.prepare("INSERT INTO season_readings VALUES (?, '2026-11-01', 50, 99, 'missing')").bind(id),
    db
      .prepare("INSERT INTO hourly_weather VALUES ('48', ?, ?, ?, ?)")
      .bind(hour, JSON.stringify({ [id]: [1, 99, 1.5, 0, 2, 0, 102, 0, 1.1, 0, 10.5, 0] }), hour, hour),
  ]);
  const latest = (await data.latest(id))!;
  const current = latest.observation;
  const [daily] = (await data.dailyHistory(id, 1))!.observations;
  const [earlier] = (await data.history(id, 2))!.observations;
  for (const reading of [
    current.snowDepth,
    current.snowfall24h,
    current.snowfallPeriods[0],
    current.precipitationPeriods[0],
    current.snowfall1h,
    current.weather!.temperature!,
    daily.snowDepthMax,
    daily.snowfall24hMax,
    latest.seasonSnowfall!,
  ]) {
    assert.deepEqual([reading.value, reading.quality, reading.state], [null, 99, 'missing']);
  }
  assert.equal(earlier.snowfall1h.state, 'not_observed');
  assert.equal(earlier.snowfall1h.value, null);
  assert.equal(latest.snowDepthChanges[0].zeroAssumedAt, null);
  assert.equal(latest.snowDepthChanges[0].value, null);
  assert.equal(current.precipitationPeriods[1].value, 2.5);
  assert.equal(current.weather!.windDirection?.value, null);
  assert.equal(current.weather!.presentWeather?.value, null);
  assert.equal(current.weather!.relativeHumidity?.value, 102);
  assert.equal(current.weather!.sunshineDuration?.value, 1.1);
  await db.prepare('UPDATE hourly_weather SET readings=json_set(readings,\'$."48141"[10]\',-1)').run();
  assert.equal((await data.latest(id))!.observation.weather!.presentWeather?.state, 'missing');
});

test('official snowfall periods and station read queries', async (t) => {
  const db = await database(t);
  const hour = Date.parse('2026-12-01T10:00:00+09:00');
  const data = (now = hour + HOUR / 2) => new SnowData(db, 'https://snow.example', 'en', now);
  const first = '48141',
    second = '48156',
    legacy = '11016',
    empty = '20356';
  const insert = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h,snowfall_24h_quality,
    snowfall_24h_status,extras,fetched_at,published_at) VALUES (?,?,?,?,?,3,8,'observed',?,?,?)`);
  const extra = (values: number[], quality = 8) =>
    JSON.stringify({ sndall: values.flatMap((v) => [v, quality, 100, 8]) });
  const row = (id: string, offset: number, depth: number | null, quality: number, state: string, extras = '{}') =>
    insert.bind(id, hour + offset * HOUR, depth, quality, state, extras, hour, hour);
  await db.batch([
    row(first, -3, 0, 5, 'observed'),
    row(first, -2, 100, 4, 'observed'),
    row(first, -1, null, 8, 'no_phenomenon'),
    row(first, 0, 6, 8, 'observed', extra([0, 1, 2, 3, 4, 5])),
    row(second, 0, 1, 8, 'observed', extra([0, 2, 3, 3, 5, 10], 5)),
    row(legacy, 0, 2, 8, 'observed'),
    row(empty, -1, 80, 8, 'observed'),
  ]);

  await t.test(
    'latest and rankings use the current fields for each period and preserve legacy 24-hour rows',
    async () => {
      const latest = await data().latest(first);
      assert.deepEqual(
        latest?.observation.snowfallPeriods.map((p) => [p.hours, p.value, p.quality]),
        snowfallHours.map((p, i) => [p, i, 8]),
      );
      assert.deepEqual(
        (await data().latest(legacy))?.observation.snowfallPeriods.map((p) => p.value),
        [null, null, null, 3, null, null],
      );
      const tied = await data().rankings({ hours: 3 });
      assert.deepEqual(
        tied.rows.map((r) => [r.rank, r.station.id, r.reading.value, r.reading.quality]),
        [
          [1, first, 0, 8],
          [1, second, 0, 5],
        ],
      );
      assert.equal(tied.eligible, 2);
      assert.ok(tied.rows.every((r) => r.observation.snowfall24h.value === 3));
      assert.match(tied.url, /\/en\/rankings\/snowfall\/3h$/);
      assert.deepEqual(
        (await data().rankings()).rows.map((r) => r.reading.value),
        [3, 3, 3],
      );
      assert.equal((await data(hour + 2 * HOUR + 1).rankings({ hours: 3 })).eligible, 0);
      await assert.rejects(data().rankings({ hours: 168 as 3 }), RangeError);
    },
  );

  await t.test('comparison uses a common hour, keeps missing observations and reports unknown IDs', async () => {
    const compared = await data().compare([second, empty, first, '00000'], 72);
    assert.deepEqual(
      compared.rows.map((r) => [r.station.id, r.snowfall.value, r.observation.observedAt]),
      [
        [second, 10, compared.observedAt],
        [empty, null, compared.observedAt],
        [first, 5, compared.observedAt],
      ],
    );
    assert.deepEqual(compared.missingStationIds, ['00000']);
    assert.equal(compared.rows[1].observation.snowDepth.value, null);
    assert.equal(new URL(compared.url).searchParams.get('station_ids'), [second, empty, first, '00000'].join(','));
    await assert.rejects(data().compare([first, first]), RangeError);
    await assert.rejects(data().compare([first]), RangeError);
  });

  await t.test(
    'statistics count requested hours, retaining 0 and excluding missing, phenomenon and poor quality',
    async () => {
      const stats = await data().statistics(first, 6);
      assert.deepEqual(stats?.snowDepth, {
        min: 0,
        max: 6,
        mean: 3,
        validCount: 2,
        expectedCount: 6,
        coverage: 2 / 6,
        quasiNormalCount: 1,
      });
      assert.equal(stats?.start, jstTimestamp(hour - 5 * HOUR));
      assert.equal(stats?.end, jstTimestamp(hour));
      assert.equal(stats?.lastValidObservedAt, stats?.end);
      assert.equal(stats?.historyUrl, (await data().history(first, 6))?.url);
      const emptyWindow = await data().statistics(empty, 1);
      assert.equal(emptyWindow?.snowDepth.mean, null);
      assert.equal(emptyWindow?.lastValidObservedAt, null);
      const older = await data().statistics(empty, 2);
      assert.equal(older?.lastValidObservedAt, jstTimestamp(hour - HOUR));
      assert.equal((await data().statistics(first))?.snowDepth.expectedCount, 168);
      assert.equal(await data().statistics('00000', 1), null);
      await assert.rejects(data().statistics(first, 337), RangeError);
      const atBoundary = await data(hour + 336 * HOUR).statistics(first, 336);
      assert.equal(atBoundary?.snowDepth.validCount, 0);
    },
  );

  await t.test('combined filters apply to valid readings of the chosen metric at the same hour', async () => {
    const found = await data().searchObservations({
      region: '長野県',
      hours: 6,
      minElevation: 418,
      maxElevation: 703,
      minSnowDepth: 1,
      maxSnowDepth: 6,
      minSnowfall: 1,
      maxSnowfall: 2,
      limit: 1,
    });
    assert.equal(found.total, 2);
    assert.deepEqual(
      found.rows.map((r) => r.station.id),
      [second],
    );
    assert.equal(new URL(found.url).searchParams.get('period_hours'), '6');
    assert.equal(new URL(found.url).searchParams.get('region'), 'nagano');
    const onlyDepth = await data().searchObservations({ sort: 'snow_depth', order: 'asc', hours: 6 });
    assert.deepEqual(
      onlyDepth.rows.map((r) => r.station.id),
      [second, legacy, first],
    );
    const validZero = await data().searchObservations({ hours: 3, maxSnowfall: 0 });
    assert.deepEqual(
      validZero.rows.map((r) => r.station.id),
      [first, second],
    );
    assert.equal((await data(hour + 2 * HOUR + 1).searchObservations()).total, 0);
    await assert.rejects(data().searchObservations({ minElevation: 3, maxElevation: 2 }), RangeError);
    await assert.rejects(data().searchObservations({ minSnowDepth: -1 }), RangeError);
  });

  await t.test('nearby filters by great-circle distance before limiting, including across the date line', async () => {
    await db.prepare('UPDATE stations SET latitude=-55,longitude=179.99 WHERE id IN (?,?)').bind(first, second).run();
    const result = await data().nearby({ latitude: -55, longitude: -179.99, radiusKm: 2, limit: 1 });
    assert.equal(result.total, 2);
    assert.deepEqual(
      result.stations.map((s) => s.station.id),
      [first],
    );
    assert.equal(result.stations[0].distanceKm, 1.276);
    assert.equal(result.source, masterSource);
    assert.equal((await data().nearby({ latitude: -55, longitude: -179.99, radiusKm: 1 })).total, 0);
    for (const args of [
      { latitude: 91, longitude: 0 },
      { latitude: 0, longitude: -181 },
      { latitude: 0, longitude: 0, radiusKm: 0 },
      { latitude: 0, longitude: 0, radiusKm: 201 },
    ]) {
      await assert.rejects(data().nearby(args), RangeError);
    }
  });
});

test('nearby snow uses the selected point and a single observation hour', async (t) => {
  const db = await database(t);
  const hour = Date.parse('2026-12-01T10:00:00+09:00');
  const data = new SnowData(db, 'https://snow.example', 'ja', hour + HOUR / 2);

  await t.test('the representative point and summits sharing its name can be selected separately', async () => {
    const choices = await data.nearbySnow({ query: '八甲田山' });
    assert.deepEqual(
      choices.candidates.map((p) => p.id),
      ['mountain-014913', 'mountain-000156', 'mountain-000157'],
    );
    const result = await data.nearbySnow({ placeId: choices.candidates[0].id });
    assert.equal(result.place?.id, 'mountain-014913');
    assert.equal(result.place?.point, 'representative');
    assert.equal(result.rows[0].station.id, '31482');
    assert.equal(result.observedAt, null);
    assert.equal(result.rows[0].observation.snowDepth.state, 'missing');
  });

  await t.test('a resort defaults to upper, and changing the point can change the nearest station', async () => {
    const mountain = await data.nearbySnow({ query: 'ニセコアンヌプリ' });
    assert.equal(mountain.place?.id, 'mountain-000104');
    const upper = await data.nearbySnow({ query: 'ニセコアンヌプリ国際スキー場' });
    const base = await data.nearbySnow({ placeId: upper.place!.id, point: 'base' });
    assert.equal(upper.place?.point, 'upper');
    assert.equal(upper.rows[0].station.name, '倶知安');
    assert.equal(upper.rows[0].distanceKm, 8.492);
    assert.equal(base.place?.point, 'base');
    assert.equal(base.rows[0].station.name, '蘭越');
    assert.equal(base.rows[0].distanceKm, 9.632);
    assert.equal(base.url, upper.url + '&point=base');
  });

  await t.test('empty searches suggest a wider radius without fetching it', async () => {
    const first = await data.nearbySnow({ query: '礼文岳' });
    assert.equal(first.status, 'no_stations');
    assert.equal(first.total, 0);
    assert.equal(first.radiusKm, 50);
    assert.equal(first.suggestedRadiusKm, 100);
    const wider = await data.nearbySnow({ placeId: first.place!.id, radiusKm: first.suggestedRadiusKm });
    assert.equal(wider.total, 6);
    assert.equal(wider.rows.length, 5);
    assert.equal(wider.rows[0].station.name, '稚内');
    assert.equal(wider.suggestedRadiusKm, null);
    const island = await data.nearbySnow({ placeId: 'mountain-000413', radiusKm: 200 });
    assert.equal(island.status, 'no_stations');
    assert.equal(island.suggestedRadiusKm, null);
  });

  await t.test('a full page of 100 stations needs one snapshot regardless of the station count', async (t) => {
    const read = t.mock.method(data, 'read');
    const full = await data.nearbySnow({ query: 'キャンモアスキーヴィレッジ', radiusKm: 200, limit: 100 });
    assert.equal(full.total, 102);
    assert.equal(full.rows.length, 100);
    assert.equal(new Set(full.rows.map((r) => r.station.id)).size, 100);
    assert.deepEqual(
      read.mock.calls.map((c) => c.arguments[0]),
      ['nearby', 'nearbySnow'],
    );
  });

  const insert = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h,snowfall_24h_quality,
    snowfall_24h_status,extras,fetched_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const extra = JSON.stringify({ sndall: snowfallHours.flatMap((_, i) => [i, 8, 100, 8]) });
  await db.batch([
    insert.bind('48141', hour, 17, 5, 'observed', 3, 8, 'observed', extra, hour, hour),
    insert.bind('48097', hour, 0, 8, 'observed', null, 1, 'missing', '{}', hour, hour),
    insert.bind('55022', hour, null, 0, 'not_observed', null, 0, 'not_observed', '{}', hour, hour),
    insert.bind('48191', hour, null, null, 'out_of_season', null, null, 'out_of_season', '{}', hour, hour),
    insert.bind('55056', hour - HOUR, 55, 8, 'observed', 13, 8, 'observed', '{}', hour, hour),
    insert.bind('48767', hour, 2, 8, 'observed', 1, 8, 'observed', '{}', hour, hour),
  ]);

  await t.test('one station still returns a reading', async () => {
    const only = await data.nearbySnow({ query: '治部坂高原スキー場' });
    assert.equal(only.total, 1);
    assert.equal(only.rows[0].station.id, '48767');
    assert.equal(only.rows[0].snowfall.value, 1);
    assert.equal(only.rows[0].observation.snowDepth.value, 2);
  });

  await t.test('the nearest five retain gaps, zero and quality at the common hour for every period', async () => {
    const result = await data.nearbySnow({ query: '白馬岳' });
    assert.equal(result.status, 'observations');
    assert.equal(result.place?.point, 'summit');
    assert.equal(result.place?.elevation, 2932);
    assert.equal(result.url, 'https://snow.example/observations/nearby-snow?place_id=mountain-000465');
    assert.equal(result.total, 10);
    assert.equal(result.hours, 24);
    assert.equal(result.observedAt, jstTimestamp(hour));
    assert.ok(result.rows.every((r) => r.observation.observedAt === result.observedAt));
    assert.deepEqual(
      result.rows.map((r) => [r.station.name, r.observation.snowDepth.value, r.snowfall.state]),
      [
        ['白馬', 17, 'observed'],
        ['小谷', 0, 'missing'],
        ['朝日', null, 'not_observed'],
        ['大町', null, 'out_of_season'],
        ['魚津', null, 'missing'],
      ],
    );
    assert.equal(result.rows[0].observation.snowDepth.quality, 5);
    assert.equal(result.rows[0].snowfall.value, 3);
    for (const [index, hours] of snowfallHours.entries()) {
      const single = await data.nearbySnow({ placeId: result.place!.id, hours, limit: 1 });
      assert.equal(single.rows.length, 1);
      assert.equal(single.total, 10);
      assert.equal(single.rows[0].snowfall.value, index);
      assert.equal(single.rows[0].snowfall.quality, 8);
      assert.ok(single.rows[0].snowfall.sourceUrl);
    }
  });

  await t.test('radius and tie breaking apply before rounding and limiting', async () => {
    const query = '白馬岳';
    await db.prepare("UPDATE stations SET latitude=36.76, longitude=137.76 WHERE id IN ('48141','48097')").run();
    const radiusKm = distanceKm(36.75851, 137.758555, 36.76, 137.76);
    const at = await data.nearbySnow({ query, radiusKm, limit: 1 });
    assert.equal(at.total, 2);
    assert.deepEqual(
      at.rows.map((r) => r.station.id),
      ['48097'],
    );
    assert.equal((await data.nearbySnow({ query, radiusKm: radiusKm - 0.000001 })).total, 0);
  });
});
