import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { joinStationMasters } from '@powdercrawl/snow-data/stations/master';
import { createWebApp } from '../apps/worker/src/web';
import { cacheKey, pageCacheScope } from '../apps/worker/src/web/cache';
import { database } from './support/database';

test('official master joins snow station IDs and combines elements across sites', async () => {
  const archives = await Promise.all(
    ['ame', 'snow'].map((kind) => readFile(new URL(`./fixtures/master/${kind}_master.zip`, import.meta.url))),
  );
  const joined = joinStationMasters(...archives);
  assert.deepEqual(
    joined.stations.map((site) => [site.id, site.snow_id, site.name_en]),
    [
      ['13011', null, 'Horonobe'],
      ['36846', null, 'Onahama'],
      ['48141', '48920', 'Hakuba'],
      ['50066', null, 'Fujisan'],
      ['74182', '74900', 'Kochi'],
    ],
  );
  const [horonobe, onahama, hakuba, fuji, kochi] = joined.stations;
  assert.deepEqual(JSON.parse(horonobe.elements), ['precipitation']);
  assert.equal(onahama.elevation, 3); // The rain gauge and wind sensor have different addresses.
  assert.ok(JSON.parse(onahama.elements).includes('wind'));
  assert.equal(JSON.parse(onahama.sensor_sites!).wind.elevation, 5);
  assert.equal(JSON.parse(kochi.sensor_sites!).wind.address, '高知市江陽町');
  assert.equal(hakuba.sensor_sites, null);
  assert.deepEqual(JSON.parse(fuji.elements), ['temperature']);
  assert.ok(JSON.parse(kochi.elements).includes('wind'));
});

test('weather station discovery uses observed elements and the actual sensor site', async (t) => {
  const db = await database(t);
  const data = new SnowData(db, 'https://powder.example');
  assert.equal((await data.search({ query: '富士山', element: 'temperature' })).stations[0]?.id, '50066');
  assert.equal((await data.search({ query: '50066', element: 'wind' })).total, 0);
  assert.equal((await data.search({ query: '13011', element: 'temperature' })).total, 0);
  const result = await data.nearby({
    element: 'wind',
    latitude: 36 + 57.8 / 60,
    longitude: 140 + 53 / 60,
    radiusKm: 0.1,
  });
  assert.equal(result.stations[0]?.station.id, '36846');
  assert.equal(result.stations[0].distanceKm, 0);
  assert.equal(result.stations[0].station.sensorSites?.wind?.elevation, 5);
});

test('snow areas match the regional counts and scan only active snow stations', async (t) => {
  const db = await database(t);
  // Retire every snow station in Tokyo and Kyushu, and keep Kanagawa's stations active without snow depth.
  // Their other stations stay active, so each area still has a station count.
  await db.batch([
    db.prepare(
      "UPDATE stations SET is_active=0 WHERE snow_id IS NOT NULL AND (prefecture_id='tokyo' OR region_id='kyushu')",
    ),
    db.prepare("UPDATE stations SET snow_id=NULL WHERE prefecture_id='kanagawa'"),
  ]);
  const data = new SnowData(db, 'https://powder.example');
  const all = await data.regions();
  const excluded = ['tokyo', 'kanagawa', 'kyushu', 'fukuoka'];
  const listed = new Set(all.map((area) => area.id));
  for (const id of excluded) assert.ok(listed.has(id), id);
  const expected = all.filter((area) => area.snowCount > 0).map((area) => area.id);
  const areas = new SnowData(db, 'https://powder.example');
  const found = await areas.snowAreas();
  assert.deepEqual([...found].sort(), expected.sort());
  for (const id of excluded) assert.ok(!found.has(id), id);
  // Hokkaido is both a region and a prefecture.
  for (const id of ['kanto', 'hokkaido', 'nagano']) assert.ok(found.has(id), id);
  const snowStations = await db
    .prepare('SELECT count(*) AS n FROM stations WHERE is_active=1 AND snow_id IS NOT NULL')
    .first<number>('n');
  assert.ok(areas.rowsRead <= snowStations!, `snow areas read ${areas.rowsRead} rows`);
});

test('the region directory counts active stations in regions, overlapping areas and prefectures', async (t) => {
  const db = await database(t);
  await db
    .prepare(`UPDATE stations SET is_active = id IN (
    SELECT MIN(id) FROM stations WHERE prefecture_id IN ('hokkaido', 'aomori', 'akita', 'aichi', 'mie') GROUP BY prefecture_id
  )`)
    .run();
  const app = createWebApp();
  const expected = [
    [
      ['hokkaido', '1'],
      ['tohoku', '2'],
      ['chubu', '1'],
      ['kinki', '1'],
    ],
    [['tokai', '2']],
    [
      ['hokkaido', '1'],
      ['aomori', '1'],
      ['akita', '1'],
      ['aichi', '1'],
      ['mie', '1'],
    ],
  ];
  for (const [prefix, headings] of [
    ['', ['地方', '広域エリア', '都道府県']],
    ['/en', ['Regions', 'Multi-prefecture areas', 'Prefectures']],
  ] as const) {
    for (const extension of ['', '.md']) {
      const response = await app.request('https://powder.example' + prefix + '/regions' + extension, {}, { DB: db });
      assert.equal(response.status, 200);
      const body = await response.text();
      const sections = body.split(extension ? /^## (.+)$/m : /<h2>([^<]+)<\/h2>/);
      assert.deepEqual(
        sections.filter((_, index) => index % 2 === 1),
        headings,
      );
      const row = extension
        ? /\/regions\/([a-z]+)\) \| (\d+) \|/g
        : /\/regions\/([a-z]+)">[^<]+<\/a><\/th><td>(\d+)<\/td>/g;
      for (const [index, section] of [sections[2], sections[4], sections[6]].entries()) {
        assert.deepEqual(
          Array.from(section.matchAll(row), (match) => match.slice(1)),
          expected[index],
        );
      }
      assert.ok(sections[4].includes(prefix ? 'Gifu, Shizuoka, Aichi, Mie' : '岐阜県、静岡県、愛知県、三重県'));
    }
  }
});

test('shared station search, ranking eligibility, gaps, quality, ties and retention', async (t) => {
  const db = await database(t);
  const at = Date.parse('2026-11-30T00:00:00+09:00');
  const data = (now = at) => new SnowData(db, 'https://powder.example', 'ja', now);
  for (const name of ['48141', 'Hakuba', '白馬', 'はくば']) {
    assert.equal((await data().search({ query: name })).stations[0].id, '48141');
  }
  const nagano = (await data().search({ region: '長野県', limit: 100 })).stations;
  const snowStations = (await data().search({ region: 'nagano', element: 'snow_depth', limit: 100 })).stations;
  assert.ok(snowStations.length < nagano.length);
  const naganoIds = snowStations.map((station) => station.id);
  assert.ok(nagano.length > 5 && nagano.every((station) => station.regionId === 'chubu'));
  assert.equal((await data().search({ query: '長野県' })).total, nagano.length);
  assert.equal((await data().search({ region: 'nagano', offset: 200 })).total, nagano.length);
  const page = await data().search({ region: '長野県', offset: 2, limit: 3 });
  assert.deepEqual(page.stations, nagano.slice(2, 5));
  assert.equal(page.url, 'https://powder.example/stations?region=nagano');
  assert.equal((await data().rankings({ region: '長野県' })).observedAt, null);
  assert.equal((await data().latest('48141')).observation.snowDepth.value, null);
  assert.equal(await data().latest('00000'), null);
  const insert = db.prepare(`INSERT INTO observations VALUES (?,?,0,8,?,?,'observed',?,'{}',?,?)`);
  const observation = (id, time, snowfall, quality, status = 'observed') =>
    insert.bind(id, time, snowfall, quality, status, time + 55 * 60_000, time + 56 * 60_000);
  await db.batch([
    observation(naganoIds[0], at, 7, 5),
    observation(naganoIds[1], at, 7, 8),
    observation(naganoIds[2], at, 0, 8),
    observation(naganoIds[3], at, 42, 4),
    observation(naganoIds[4], at, null, 1, 'missing'),
    observation(naganoIds[5], at, null, null, 'out_of_season'),
    observation(naganoIds[6], at - HOUR, 90, 8),
    observation(naganoIds[0], at - 2 * HOUR, 3, 8),
    observation(naganoIds[0], at - 336 * HOUR, 999, 8),
  ]);
  await db
    .prepare(
      "UPDATE observations SET snow_depth=NULL,snow_depth_status='no_phenomenon' WHERE station_id=? AND observed_at=?",
    )
    .bind(naganoIds[1], at)
    .run();
  for (const [age, ranks] of [
    [2 * HOUR, [1, 1, 3]],
    [2 * HOUR + 1, []],
  ] as const) {
    const repo = data(at + age);
    const ranking = await repo.rankings({ region: 'nagano' });
    const latest = await repo.latest(naganoIds[0]);
    assert.equal(latest.observation.observedAt, jstTimestamp(at));
    assert.equal(latest.observation.snowDepth.state, 'observed');
    assert.equal(latest.observation.snowDepth.value, 0);
    const dry = (await repo.latest(naganoIds[1])).observation.snowDepth;
    assert.equal(dry.value, null);
    assert.equal(dry.quality, 8);
    assert.equal(dry.state, 'no_phenomenon');
    assert.equal(dry.sourceUrl, latest.observation.snowDepth.sourceUrl);
    assert.match(latest.observation.snowDepth.sourceUrl, /snc00_202611300000.csv$/);
    assert.deepEqual(
      ranking.rows.map((row) => row.rank),
      ranks,
    );
    assert.equal(ranking.eligible, ranks.length);
    assert.equal(ranking.total, snowStations.length);
    assert.equal(ranking.excluded, snowStations.length - ranks.length);
    if (ranks.length) {
      assert.equal(ranking.rows[0].observation.snowfall24h.quality, 5);
      assert.equal(ranking.rows[2].observation.snowfall24h.value, 0);
    }
  }
  const repo = data(at + 55 * 60_000);
  const recent = await repo.history(naganoIds[0], 336);
  assert.equal(recent.observations.length, 336);
  assert.deepEqual(
    recent.observations.slice(-3).map((row) => row.snowfall24h.value),
    [3, null, 7],
  );
  assert.equal(recent.availableFrom, jstTimestamp(at - 2 * HOUR));
  assert.equal(recent.availableTo, jstTimestamp(at));
  assert.equal((await repo.latest(naganoIds[5])).observation.snowfall24h.state, 'out_of_season');
  assert.equal((await repo.latest(naganoIds[6])).observation.snowfall24h.state, 'missing');
  assert.equal((await repo.history(naganoIds[6])).observations.length, 72);
  await assert.rejects(repo.history(naganoIds[0], 337), RangeError);
  await assert.rejects(repo.rankings({ limit: 101 }), RangeError);
  await assert.rejects(repo.rankings({ region: 'unmapped' }), RangeError);
});

test('a ranking whose limit cuts through a tie counts the tied stations it leaves out', async (t) => {
  const db = await database(t);
  const insert = db.prepare(`INSERT INTO observations VALUES (?,?,0,8,?,?,'observed',?,'{}',?,?)`);
  // One case per reference hour, each the latest when read half an hour later.
  const hour = (index: number) => Date.parse('2026-12-18T05:00:00+09:00') + index * HOUR;
  const reading = (index: number, id: string, snowfall: number | null, quality = 8) =>
    insert.bind(
      id,
      hour(index),
      snowfall,
      quality,
      snowfall === null ? 'missing' : 'observed',
      hour(index),
      hour(index),
    );
  await db.batch([
    // Sugadaira's 16 cm has quality 4, so it is excluded rather than tied.
    reading(0, '48141', 23),
    reading(0, '48097', 16),
    reading(0, '48156', 16),
    reading(0, '48191', 5),
    reading(0, '48216', 16, 4),
    // Two stations share the most.
    reading(1, '48097', 16),
    reading(1, '48156', 16),
    reading(1, '48141', 5),
    // No snow fell at any station with a reading.
    ...['48097', '48141', '48156', '48191'].map((id) => reading(2, id, 0)),
    // No station has a usable reading.
    reading(3, '48141', null),
  ]);
  const cut = (result: Awaited<ReturnType<SnowData['rankings']>>) => {
    assert.equal(result.excluded, result.total - result.eligible);
    return [
      result.rows.map(({ rank, station, reading }) => [rank, station.id, reading.value]),
      result.omittedTiedStations,
      result.eligible,
    ];
  };
  const read = (index: number) => new SnowData(db, 'https://powder.example', 'en', hour(index) + HOUR / 2);
  const ranked = async (index: number, limit: number) => cut(await read(index).rankings({ region: 'nagano', limit }));
  const top = [1, '48141', 23];
  const second = [2, '48097', 16];
  assert.deepEqual(await ranked(0, 2), [[top, second], 1, 4]);
  // Japan cuts the same tie, since only these stations have readings.
  assert.deepEqual(cut(await read(0).rankings({ limit: 2 })), [[top, second], 1, 4]);
  assert.deepEqual(await ranked(0, 3), [[top, second, [2, '48156', 16]], 0, 4]);
  assert.deepEqual(await ranked(0, 1), [[top], 0, 4]);
  assert.deepEqual(await ranked(1, 1), [[[1, '48097', 16]], 1, 3]);
  assert.deepEqual(await ranked(2, 2), [
    [
      [1, '48097', 0],
      [1, '48141', 0],
    ],
    2,
    4,
  ]);
  assert.deepEqual(await ranked(3, 2), [[], 0, 0]);

  // The ranking page states the stations left out with the counts.
  t.mock.timers.enable({ apis: ['Date'], now: hour(0) + HOUR / 2 });
  const url = 'https://powder.example/en/regions/nagano/rankings/snowfall/24h?limit=2';
  for (const accept of ['text/html', 'text/markdown']) {
    const response = await createWebApp().request(url, { headers: { accept } }, { DB: db });
    assert.equal(response.status, 200);
    assert.ok(
      (await response.text())
        .replace(/<[^>]+>/g, '')
        .includes(
          '13 stations considered, 4 eligible, 9 excluded. 1 more station shares rank 2 but is not shown because of the limit.',
        ),
      accept,
    );
  }
});

test('AMeDAS snowfall keeps its own hour and never fills a missing hour with an older value', async (t) => {
  const db = await database(t);
  const station = '48141';
  const now = Date.UTC(2026, 10, 30, 12);
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  await db.batch([
    db
      .prepare('INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?,?,?,?)')
      .bind(now, 'test-source', 'test-digest', now),
    db.prepare("INSERT INTO hourly_snowfall VALUES (?,?,2,0,'observed',?,?)").bind(station, now, now, now),
  ]);
  const beforeCsv = await data.latest(station);
  assert.equal(beforeCsv.observation.observedAt, null);
  assert.equal(beforeCsv.observation.snowfall1h.observedAt, jstTimestamp(now));
  assert.equal(beforeCsv.observation.snowfall1h.value, 2);
  const history = await data.history(station, 1);
  assert.equal(history.availableTo, beforeCsv.observation.snowfall1h.observedAt);
  assert.deepEqual(history.observations[0].snowfall1h, beforeCsv.observation.snowfall1h);

  const next = now + HOUR;
  await db
    .prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,'missing','missing','{}',?,?)`)
    .bind(station, next, next, next)
    .run();
  const gap = (await new SnowData(db, 'https://powder.example', 'ja', next).latest(station)).observation.snowfall1h;
  assert.equal(gap.observedAt, jstTimestamp(next));
  assert.equal(gap.value, null);
  assert.equal(gap.sourceUrl, null);
});

test('station depth changes compare exact endpoints in the retained national snapshot', async (t) => {
  const db = await database(t);
  const station = '48141';
  const at = Date.UTC(2026, 10, 30);
  const time = (hours: number) => jstTimestamp(at + hours * HOUR);
  const repository = (now = at) => new SnowData(db, 'https://powder.example', 'ja', now);
  const latest = (now = at) => repository(now).latest(station);
  const empty = await latest();
  for (const change of empty.snowDepthChanges) {
    assert.deepEqual(
      [change.value, change.zeroAssumedAt, change.observedSpan, change.start.observedAt, change.end.observedAt],
      [null, null, null, null, null],
    );
  }

  const insert = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,?,?,'observed','missing','{}',?,?)`);
  const depth = (hours: number, cm: number, quality = 8, id = station) =>
    insert.bind(id, at + hours * HOUR, cm, quality, at + hours * HOUR, at + hours * HOUR);
  await db.batch([depth(-168, 0, 5), depth(-167, 90), depth(-71, 80), depth(0, 3), depth(1, 4, 8, '74182')]);
  const missingStart = await latest();
  const [threeDays, sevenDays] = missingStart.snowDepthChanges;
  assert.equal(threeDays.value, 3);
  assert.equal(threeDays.zeroAssumedAt, 'start');
  assert.equal(threeDays.observedSpan.value, -77);
  assert.equal(threeDays.observedSpan.start.observedAt, time(-71));
  assert.equal(threeDays.observedSpan.start.snowDepth.value, 80);
  assert.deepEqual(threeDays.observedSpan.end, threeDays.end);
  assert.equal(threeDays.start.observedAt, time(-72));
  assert.equal(threeDays.start.snowDepth.state, 'missing');
  assert.equal(threeDays.start.snowDepth.value, null);
  assert.equal(threeDays.start.snowDepth.sourceUrl, null);
  assert.equal(sevenDays.value, 3);
  assert.equal(sevenDays.zeroAssumedAt, null);
  assert.equal(sevenDays.observedSpan, null);
  assert.equal(sevenDays.unit, 'cm');
  assert.equal(sevenDays.start.observedAt, time(-168));
  assert.equal(sevenDays.start.snowDepth.quality, 5);
  assert.match(sevenDays.start.snowDepth.sourceUrl, /snc00_202611230900.csv$/);
  assert.deepEqual(sevenDays.end, { observedAt: time(0), snowDepth: missingStart.observation.snowDepth });

  // With valid endpoints, filling intermediate hours must not increase read costs.
  await depth(-72, 7).run();
  const sparse = repository();
  await sparse.latest(station);
  await db.batch(Array.from({ length: 48 }, (_, i) => depth(-1 - i, 2)));
  const filled = repository();
  await filled.latest(station);
  assert.equal(filled.rowsRead, sparse.rowsRead);

  assert.deepEqual(
    (await latest()).snowDepthChanges.map((change) => change.value),
    [-4, 3],
  );
  const update = db.prepare(
    'UPDATE observations SET snow_depth=?,snow_depth_quality=?,snow_depth_status=? WHERE station_id=? AND observed_at=?',
  );
  await update.bind(0, 5, 'observed', station, at).run();
  const zero = await latest();
  assert.deepEqual(
    zero.snowDepthChanges.map((change) => change.value),
    [-7, 0],
  );
  assert.equal(zero.snowDepthChanges[1].end.snowDepth.quality, 5);

  const missingEnd = await latest(at + HOUR);
  assert.equal(missingEnd.observation.observedAt, time(1));
  assert.equal(missingEnd.snowDepthChanges[0].start.snowDepth.value, 80);
  assert.equal(missingEnd.snowDepthChanges[0].end.snowDepth.state, 'missing');
  assert.deepEqual(
    missingEnd.snowDepthChanges.map((change) => [change.value, change.zeroAssumedAt]),
    [
      [-80, 'end'],
      [-90, 'end'],
    ],
  );
  assert.equal(missingEnd.snowDepthChanges[0].observedSpan.end.observedAt, time(0));
  await db.prepare('DELETE FROM observations WHERE station_id=?').bind('74182').run();
  assert.equal((await latest(at + 168 * HOUR - 1)).snowDepthChanges[1].value, 0);
  const expired = (await latest(at + 168 * HOUR)).snowDepthChanges[1];
  assert.equal(expired.value, null);
  assert.equal(expired.start.snowDepth.sourceUrl, null);
  assert.equal(expired.zeroAssumedAt, null);
  assert.equal(expired.observedSpan, null);

  await update.bind(7, 4, 'observed', station, at - 72 * HOUR).run();
  assert.deepEqual(
    (await latest()).snowDepthChanges.map((change) => change.value),
    [null, 0],
  );
  await update.bind(0, 4, 'observed', station, at).run();
  assert.equal((await latest()).snowDepthChanges[1].value, null);
  await update.bind(null, 8, 'no_phenomenon', station, at).run();
  const dry = (await latest()).snowDepthChanges[1];
  assert.equal(dry.end.snowDepth.state, 'no_phenomenon');
  assert.equal(dry.value, null);
  assert.equal(dry.zeroAssumedAt, null);
  assert.equal(dry.observedSpan, null);
});

test('only actual missing endpoints can assume zero; partial spans use two distinct usable observations', async (t) => {
  const db = await database(t);
  const at = Date.UTC(2026, 10, 30);
  const time = (hours: number) => at + hours * HOUR;
  const station = '48141';
  const insert = db.prepare(`INSERT OR REPLACE INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,?,?,?,'missing','{}',?,?)`);
  const depth = (hours: number, cm: number | null, quality: number | null, state: string) =>
    insert.bind(station, time(hours), cm, quality, state, at, at);
  const threeDays = async () =>
    (await new SnowData(db, 'https://powder.example', 'ja', at).latest(station)).snowDepthChanges[0];
  await db.batch([
    depth(-73, 200, 8, 'observed'),
    depth(-72, null, 1, 'missing'),
    depth(-71, 30, 4, 'observed'),
    depth(-70, 0, 5, 'observed'),
    depth(-1, null, 8, 'no_phenomenon'),
    depth(0, null, 1, 'missing'),
  ]);
  let change = await threeDays();
  assert.deepEqual([change.value, change.zeroAssumedAt, change.observedSpan], [null, null, null]);
  await depth(-2, 8, 8, 'observed').run();
  change = await threeDays();
  assert.equal(change.value, null);
  assert.equal(change.zeroAssumedAt, null);
  assert.equal(change.observedSpan.value, 8);
  assert.equal(change.observedSpan.start.observedAt, jstTimestamp(time(-70)));
  assert.equal(change.observedSpan.start.snowDepth.quality, 5);
  assert.equal(change.observedSpan.end.observedAt, jstTimestamp(time(-2)));

  await depth(0, 0, 8, 'observed').run();
  change = await threeDays();
  assert.equal(change.value, 0);
  assert.equal(change.zeroAssumedAt, 'start');
  assert.equal(change.start.snowDepth.value, null);
  assert.equal(change.start.snowDepth.quality, 1);
  assert.match(change.start.snowDepth.sourceUrl, /snc00_/);
  for (const [cm, quality, state] of [
    [5, 4, 'observed'],
    [null, 8, 'no_phenomenon'],
    [null, null, 'out_of_season'],
    [null, 0, 'not_observed'],
  ] as const) {
    await depth(-72, cm, quality, state).run();
    change = await threeDays();
    assert.deepEqual([change.value, change.zeroAssumedAt, change.observedSpan], [null, null, null]);
  }
});

test('a publication between endpoint and span reads applies to the whole station response', async (t) => {
  const db = await database(t);
  const station = '48141';
  const now = Date.UTC(2026, 10, 30);
  const insert = db.prepare(`INSERT OR REPLACE INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,?,?,?,'missing','{}',?,?)`);
  const depth = (hours: number, cm: number | null, quality: number, state = 'observed') =>
    insert.bind(station, now + hours * HOUR, cm, quality, state, now, now);
  await db.batch([depth(-72, 99, 8), depth(-1, 3, 8)]);
  let reads = 0;
  const publishingDb = {
    prepare: (sql: string) => db.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const results = await db.batch(statements);
      if (++reads === 1) {
        await db.batch([depth(-168, 20, 5), depth(-72, null, 1, 'missing'), depth(-71, 7, 5), depth(0, 11, 8)]);
      }
      return results;
    },
  } as unknown as D1Database;
  const result = await new SnowData(publishingDb, 'https://powder.example', 'ja', now).latest(station);
  const [threeDays, sevenDays] = result.snowDepthChanges;
  assert.equal(reads, 2);
  assert.equal(result.observation.observedAt, jstTimestamp(now));
  assert.equal(result.observation.snowDepth.value, 11);
  assert.deepEqual(
    [threeDays.start.snowDepth.state, threeDays.zeroAssumedAt, threeDays.value],
    ['missing', 'start', 11],
  );
  assert.equal(threeDays.observedSpan.value, 4);
  assert.equal(threeDays.observedSpan.start.observedAt, jstTimestamp(now - 71 * HOUR));
  assert.deepEqual(threeDays.observedSpan.end, threeDays.end);
  assert.deepEqual([sevenDays.value, sevenDays.zeroAssumedAt, sevenDays.observedSpan], [-9, null, null]);
});

test('latest station observations take one D1 round trip', async (t) => {
  const db = await database(t);
  const station = '48141';
  const now = Date.UTC(2026, 10, 30);
  const insert = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,30,8,'observed','missing','{}',?,?)`);
  await db.batch([-168, -72, 0].map((hours) => insert.bind(station, now + hours * HOUR, now, now)));
  let batches = 0;
  // Bound statements can only run in a batch, so a separate query fails this test.
  const batchOnly = {
    prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ bound: db.prepare(sql).bind(...values) }) }),
    batch: (statements: { bound: D1PreparedStatement }[]) => {
      batches++;
      return db.batch(statements.map((statement) => statement.bound));
    },
  } as unknown as D1Database;
  const result = await new SnowData(batchOnly, 'https://powder.example', 'ja', now).latest(station);
  assert.equal(batches, 1);
  assert.equal(result?.observation.snowDepth.value, 30);
  assert.equal(result?.snowDepthChanges[1].value, 0);
});

test('Web cache keys track ranking eligibility, retention and reporting boundaries', async (t) => {
  const db = await database(t);
  const observedAt = Date.UTC(2026, 10, 30);
  const station = '48141';
  const origin = 'https://powder.example';
  const insertObservation = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth_status,snowfall_24h,snowfall_24h_quality,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,'missing',7,8,'observed','{}',?,?)`);
  await insertObservation.bind(station, observedAt, observedAt, observedAt).run();
  const dataAt = (now: number) => new SnowData(db, origin, 'ja', now);
  const keyAt = async (path: string, now: number, requestPath = path) => {
    const url = new URL(requestPath, origin);
    return (await cacheKey({ DB: db } as Env, url, now, pageCacheScope(path, 'html'))).url;
  };

  const latestPath = '/stations/' + station;
  const dayStart = Date.parse('2026-11-30T00:00:00+09:00');
  const seasonUpdate = dayStart + 5 * HOUR + 15 * 60_000;
  for (const requestPath of [latestPath, '/en' + latestPath + '.md']) {
    assert.notEqual(
      await keyAt(latestPath, seasonUpdate - 1, requestPath),
      await keyAt(latestPath, seasonUpdate, requestPath),
    );
  }
  assert.notEqual(await keyAt(latestPath + '/daily', dayStart - 1), await keyAt(latestPath + '/daily', dayStart));
  const halfPast = observedAt + 90 * 60_000;
  assert.equal(await keyAt(latestPath, halfPast), await keyAt(latestPath, halfPast + 1));

  const rankedThrough = observedAt + 120 * 60_000;
  const rankingsPath = '/rankings/snowfall/24h';
  assert.equal((await dataAt(rankedThrough).rankings()).eligible, 1);
  assert.equal((await dataAt(rankedThrough + 1).rankings()).eligible, 0);
  assert.notEqual(await keyAt(rankingsPath, rankedThrough), await keyAt(rankingsPath, rankedThrough + 1));

  const nextPublication = observedAt + HOUR + 55 * 60_000;
  const lastHour = async (now: number) => (await dataAt(now).history(station, 1))?.observations[0].observedAt;
  assert.equal(await lastHour(nextPublication - 1), jstTimestamp(observedAt));
  assert.equal(await lastHour(nextPublication), jstTimestamp(observedAt + HOUR));
  assert.notEqual(
    await keyAt(latestPath + '/hourly', nextPublication - 1),
    await keyAt(latestPath + '/hourly', nextPublication),
  );

  const expires = observedAt + 14 * 24 * HOUR;
  assert.equal((await dataAt(expires - 1).latest(station))?.observation.observedAt, jstTimestamp(observedAt));
  assert.equal((await dataAt(expires).latest(station))?.observation.observedAt, null);
  assert.notEqual(await keyAt(latestPath, expires - 1), await keyAt(latestPath, expires));

  const nextHour = observedAt + HOUR;
  const earlyPublication = nextHour + 53 * 60_000;
  await insertObservation.bind(station, nextHour, earlyPublication, earlyPublication).run();
  assert.equal(await lastHour(earlyPublication), jstTimestamp(nextHour));
});
