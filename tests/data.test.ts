import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { database } from './support/database';
import { SnowData } from '@powdercrawl/snow-data/query';
import { createWebApp } from '../apps/worker/src/web';
import { cacheKey } from '../apps/worker/src/web/cache';
import { joinStationMasters } from '@powdercrawl/snow-data/stations/master';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { refreshStations } from '../apps/worker/src/ingest/station-master';
import { releaseReport } from '../scripts/release/report.mjs';
import { invocationTrace } from '../scripts/release/traces.mjs';

test('official master joins and atomic weekly refresh', async t => {
  const archives = await Promise.all(['ame','snow'].map(kind => readFile(new URL(`./fixtures/master/${kind}_master.zip`, import.meta.url))));
  const joined = joinStationMasters(...archives);
  assert.deepEqual(joined.stations.map(site => [site.id, site.snow_id, site.name_en]), [
    ['48141','48920','Hakuba'], ['74182','74900','Kochi'],
  ]);
  assert.ok(JSON.parse(joined.stations[1].elements).includes('wind'));

  const db = await database(t);
  // Databases seeded before the archives had separate versions record one shared date.
  await db.prepare("UPDATE station_master SET version='20260324'").run();
  const served = [...archives];
  const redated = (index: number, date: string) => {
    const [[name, csv]] = Object.entries(unzipSync(archives[index]));
    return zipSync({ [name.replace('20260324', date)]: csv });
  };
  const original = fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname !== 'www.jma.go.jp') return original(input, init);
    return new Response(served[url.pathname.endsWith('/ame_master.zip') ? 0 : 1]);
  });
  const data = new SnowData(db, 'https://powder.example');
  assert.equal((await data.stationIds()).length, 336);
  const changed = await refreshStations(db);
  assert.equal(changed.changed, true);
  assert.deepEqual(await data.stationIds(), ['48141', '74182']);
  assert.equal((await refreshStations(db)).changed, false);
  assert.equal(await db.prepare('SELECT count(*) n FROM stations').first('n'), 336);
  served[1] = redated(1, '20260325');
  assert.equal((await refreshStations(db)).changed, true);
  const version = () => db.prepare('SELECT version FROM station_master WHERE id=1').first('version');
  assert.equal(await version(), '20260324/20260325');
  served[0] = redated(0, '20260326');
  served[1] = archives[1];
  assert.equal((await refreshStations(db)).changed, false);
  assert.equal(await version(), '20260324/20260325');
  served[1] = redated(1, '20260325');
  assert.equal((await refreshStations(db)).changed, true);
  assert.equal(await version(), '20260326/20260325');
  served[0] = archives[0];
  served[1] = redated(1, '20260327');
  assert.equal((await refreshStations(db)).changed, false);
  assert.equal(await version(), '20260326/20260325');
});

test('the region directory lists active regions and prefectures separately in geographic order', async t => {
  const db = await database(t);
  await db.prepare(`UPDATE stations SET active = id IN (
    SELECT MIN(id) FROM stations WHERE prefecture_id IN ('hokkaido', 'aomori', 'akita', 'aichi') GROUP BY prefecture_id
  )`).run();
  const app = createWebApp();
  const expected = [
    [['hokkaido', '1'], ['tohoku', '2'], ['chubu', '1']],
    [['hokkaido', '1'], ['aomori', '1'], ['akita', '1'], ['aichi', '1']],
  ];
  for (const [prefix, headings] of [['', ['地方', '都道府県']], ['/en', ['Regions', 'Prefectures']]] as const) {
    for (const extension of ['', '.md']) {
      const response = await app.request('https://powder.example' + prefix + '/regions' + extension, {}, { DB: db });
      assert.equal(response.status, 200);
      const body = await response.text();
      const sections = body.split(extension ? /^## (.+)$/m : /<h2>([^<]+)<\/h2>/);
      assert.deepEqual(sections.filter((_, index) => index % 2 === 1), headings);
      const row = extension
        ? /\/regions\/([a-z]+)\) \| (\d+) \|/g
        : /\/regions\/([a-z]+)">[^<]+<\/a><\/th><td>(\d+)<\/td>/g;
      for (const [index, section] of [sections[2], sections[4]].entries()) {
        assert.deepEqual(Array.from(section.matchAll(row), match => match.slice(1)), expected[index]);
      }
    }
  }
});

test('weekly master refresh reports usage once for updates, unchanged archives and failures', async t => {
  const db = await database(t);
  const archives = await Promise.all(['ame', 'snow'].map(kind =>
    readFile(new URL(`./fixtures/master/${kind}_master.zip`, import.meta.url))));
  let unavailable = false;
  const original = fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname !== 'www.jma.go.jp') return original(input, init);
    const snow = url.pathname.endsWith('/snow_master.zip');
    if (snow && unavailable) return new Response(null, { status: 503 });
    return new Response(archives[snow ? 1 : 0]);
  });
  const log = t.mock.method(console, 'log', () => {});
  assert.equal((await refreshStations(db)).changed, true);
  assert.equal((await refreshStations(db)).changed, false);
  unavailable = true;
  await assert.rejects(refreshStations(db), /JMA snow_master returned 503/);
  unavailable = false;
  await db.prepare("UPDATE station_master SET digest=''").run();
  await db.prepare("CREATE TRIGGER reject_refresh BEFORE UPDATE ON station_master BEGIN SELECT RAISE(ABORT, 'refresh interrupted'); END").run();
  await assert.rejects(refreshStations(db), /refresh interrupted/);

  const measurements = log.mock.calls.map(call => JSON.parse(call.arguments[0]));
  assert.deepEqual(measurements.map(row => [row.operation, row.outcome, row.fetches, row.files, row.d1Statements]), [
    ['station_master', 'ok', 2, 2, 4], ['station_master', 'ok', 2, 2, 1],
    ['station_master', 'failed', 2, 1, 0], ['station_master', 'failed', 2, 2, 1],
  ]);
  const [updated, unchanged, offline, aborted] = measurements;
  assert.ok(updated.rowsWritten > 0 && updated.stations === 2);
  assert.equal(unchanged.rowsWritten, 0);
  assert.equal(offline.rowsRead, 0);
  assert.ok(aborted.rowsRead > 0);
  assert.ok(measurements.every(row => Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0));

  const traces = measurements.map(row => invocationTrace([
    { $metadata: { type: 'cf-worker-event' }, timestamp: 1,
      $workers: { eventType: 'scheduled', event: { cron: '32 18 * * SUN' }, outcome: row.outcome === 'ok' ? 'ok' : 'exception' } },
    { $metadata: { type: 'cf-worker-log' }, source: { message: JSON.stringify(row) } },
  ]));
  const report = await releaseReport(traces, []);
  assert.deepEqual(report.groups.map(group => [group.activity, group.samples, group.usageSamples]), [
    ['updated', 1, 1], ['unchanged', 1, 1], ['failed', 2, 1],
  ]);
  assert.equal(report.coverage.incompleteUsage, 1);
  assert.equal(report.groups[2].usage.rowsRead, aborted.rowsRead);

  // An unavailable console must not replace the original upstream failure.
  log.mock.mockImplementation(() => { throw new Error('logging interrupted'); });
  unavailable = true;
  await assert.rejects(refreshStations(db), /JMA snow_master returned 503/);
});

test('shared station search, freshness boundaries, gaps, quality, ties and retention', async t => {
  const db = await database(t);
  const at = Date.parse('2026-11-30T00:00:00+09:00');
  const data = (now = at) => new SnowData(db, 'https://powder.example', 'ja', now);
  for (const name of ['48141', 'Hakuba', '白馬', 'はくば']) {
    assert.equal((await data().search({ query: name })).stations[0].id, '48141');
  }
  const nagano = (await data().search({ region: '長野県', limit: 100 })).stations;
  const naganoIds = nagano.map(station => station.id);
  assert.ok(nagano.length > 5 && nagano.every(station => station.regionId === 'chubu'));
  assert.equal((await data().search({ query: '長野県' })).total, nagano.length);
  assert.equal((await data().search({ region: 'nagano', offset: 200 })).total, nagano.length);
  const page = await data().search({ region: '長野県', offset: 2, limit: 3 });
  assert.deepEqual(page.stations, nagano.slice(2, 5));
  assert.equal(page.url, 'https://powder.example/stations?region=nagano');
  assert.equal((await data().rankings({ region:'長野県' })).observedAt, null);
  assert.equal((await data().latest('48141')).observation.snowDepth.value, null);
  assert.equal(await data().latest('00000'), null);
  const insert = db.prepare(`INSERT INTO observations VALUES (?,?,0,8,?,?,'observed',?,'{}',?,?)`);
  const observation = (id, time, snowfall, quality, status = 'observed') =>
    insert.bind(id, time, snowfall, quality, status, time+55*60_000, time+56*60_000);
  await db.batch([
    observation(naganoIds[0], at, 7, 5), observation(naganoIds[1], at, 7, 8),
    observation(naganoIds[2], at, 0, 8), observation(naganoIds[3], at, 42, 4),
    observation(naganoIds[4], at, null, 1, 'missing'),
    observation(naganoIds[5], at, null, null, 'out_of_season'),
    observation(naganoIds[6], at-HOUR, 90, 8), observation(naganoIds[0], at-2*HOUR, 3, 8),
    observation(naganoIds[0], at-336*HOUR, 999, 8),
  ]);
  await db.prepare("UPDATE observations SET snow_depth=NULL,snow_depth_status='no_phenomenon' WHERE station_id=? AND observed_at=?")
    .bind(naganoIds[1], at).run();
  for (const [age, freshness] of [[90*60_000, 'fresh'], [90*60_000+1, 'delayed'], [120*60_000, 'delayed'], [120*60_000+1, 'stale']]) {
    const repo = data(at + age);
    const ranking = await repo.rankings({ region: 'nagano' });
    const latest = await repo.latest(naganoIds[0]);
    assert.equal(latest.observation.snowfall24h.freshness, freshness);
    assert.equal(latest.observation.snowDepth.state, 'observed');
    assert.equal(latest.observation.snowDepth.value, 0);
    const dry = (await repo.latest(naganoIds[1])).observation.snowDepth;
    assert.equal(dry.value, null);
    assert.equal(dry.quality, 8);
    assert.equal(dry.state, 'no_phenomenon');
    assert.equal(dry.freshness, freshness);
    assert.equal(dry.sourceUrl, latest.observation.snowDepth.sourceUrl);
    assert.match(latest.observation.snowDepth.sourceUrl, /snc00_202611300000.csv$/);
    const ranks = freshness === 'stale' ? [] : [1,1,3];
    assert.deepEqual(ranking.rows.map(row => row.rank), ranks);
    assert.equal(ranking.eligible, ranks.length);
    assert.equal(ranking.total, nagano.length);
    assert.equal(ranking.excluded, nagano.length - ranks.length);
    if (ranks.length) {
      assert.equal(ranking.rows[0].observation.snowfall24h.quality, 5);
      assert.equal(ranking.rows[2].observation.snowfall24h.value, 0);
    }
  }
  const repo = data(at + 55*60_000);
  const recent = await repo.history(naganoIds[0], 336);
  assert.equal(recent.observations.length, 336);
  assert.deepEqual(recent.observations.slice(-3).map(row => row.snowfall24h.value), [3, null, 7]);
  assert.equal(recent.availableFrom, new Date(at-2*HOUR).toISOString());
  assert.equal(recent.availableTo, new Date(at).toISOString());
  assert.equal((await repo.latest(naganoIds[5])).observation.snowfall24h.freshness, 'out_of_season');
  assert.equal((await repo.latest(naganoIds[6])).observation.snowfall24h.freshness, 'missing');
  assert.equal((await repo.latest(naganoIds[6])).observation.snowfall24h.state, 'missing');
  assert.equal((await repo.history(naganoIds[6])).observations.length, 72);
  await assert.rejects(repo.history(naganoIds[0],337), RangeError);
  await assert.rejects(repo.rankings({limit:101}), RangeError);
  await assert.rejects(repo.rankings({region:'unmapped'}), RangeError);
});

test('AMeDAS snowfall keeps its own hour and never fills a missing hour with an older value', async t => {
  const db = await database(t);
  const station = '48141';
  const now = Date.UTC(2026, 10, 30, 12);
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  await db.batch([
    db.prepare('INSERT INTO hourly_snowfall_ingests VALUES (?,?,?,?)').bind(now, 'test-source', 'test-digest', now),
    db.prepare('INSERT INTO hourly_snowfall VALUES (?,?,2,0,\'observed\',?,?)').bind(station, now, now, now),
  ]);
  const beforeCsv = await data.latest(station);
  assert.equal(beforeCsv.observation.observedAt, null);
  assert.equal(beforeCsv.observation.snowfall1h.observedAt, new Date(now).toISOString());
  assert.equal(beforeCsv.observation.snowfall1h.value, 2);
  const history = await data.history(station, 1);
  assert.equal(history.availableTo, beforeCsv.observation.snowfall1h.observedAt);
  assert.deepEqual(history.observations[0].snowfall1h, beforeCsv.observation.snowfall1h);

  const next = now + HOUR;
  await db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,'missing','missing','{}',?,?)`).bind(station, next, next, next).run();
  const gap = (await new SnowData(db, 'https://powder.example', 'ja', next).latest(station)).observation.snowfall1h;
  assert.equal(gap.observedAt, new Date(next).toISOString());
  assert.equal(gap.value, null);
  assert.equal(gap.sourceUrl, null);
});

test('station depth changes compare exact endpoints in the retained national snapshot', async t => {
  const db = await database(t);
  const station = '48141';
  const at = Date.UTC(2026, 10, 30);
  const time = (hours: number) => new Date(at + hours * HOUR).toISOString();
  const repository = (now = at) => new SnowData(db, 'https://powder.example', 'ja', now);
  const latest = (now = at) => repository(now).latest(station);
  const empty = await latest();
  for (const change of empty.snowDepthChanges) {
    assert.deepEqual([change.value, change.zeroAssumedAt, change.observedSpan, change.start.observedAt, change.end.observedAt],
      [null, null, null, null, null]);
  }

  const insert = db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,?,?,'observed','missing','{}',?,?)`);
  const depth = (hours: number, cm: number, quality = 8, id = station) =>
    insert.bind(id, at + hours * HOUR, cm, quality, at + hours * HOUR, at + hours * HOUR);
  await db.batch([
    depth(-168, 0, 5), depth(-167, 90), depth(-71, 80), depth(0, 3),
    depth(1, 4, 8, '74182'),
  ]);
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
  assert.deepEqual(sevenDays.end, { observedAt: time(0), ageMinutes: 0, snowDepth: missingStart.observation.snowDepth });

  // With valid endpoints, filling intermediate hours must not increase read costs.
  await depth(-72, 7).run();
  const sparse = repository();
  await sparse.latest(station);
  await db.batch(Array.from({ length: 48 }, (_, i) => depth(-1 - i, 2)));
  const filled = repository();
  await filled.latest(station);
  assert.equal(filled.rowsRead, sparse.rowsRead);

  assert.deepEqual((await latest()).snowDepthChanges.map(change => change.value), [-4, 3]);
  const update = db.prepare('UPDATE observations SET snow_depth=?,snow_depth_quality=?,snow_depth_status=? WHERE station_id=? AND observed_at=?');
  await update.bind(0, 5, 'observed', station, at).run();
  const zero = await latest();
  assert.deepEqual(zero.snowDepthChanges.map(change => change.value), [-7, 0]);
  assert.equal(zero.snowDepthChanges[1].end.snowDepth.quality, 5);

  const missingEnd = await latest(at + HOUR);
  assert.equal(missingEnd.observation.observedAt, time(1));
  assert.equal(missingEnd.snowDepthChanges[0].start.snowDepth.value, 80);
  assert.equal(missingEnd.snowDepthChanges[0].end.snowDepth.state, 'missing');
  assert.deepEqual(missingEnd.snowDepthChanges.map(change => [change.value, change.zeroAssumedAt]), [[-80, 'end'], [-90, 'end']]);
  assert.equal(missingEnd.snowDepthChanges[0].observedSpan.end.observedAt, time(0));
  await db.prepare('DELETE FROM observations WHERE station_id=?').bind('74182').run();
  assert.equal((await latest(at + 168 * HOUR - 1)).snowDepthChanges[1].value, 0);
  const expired = (await latest(at + 168 * HOUR)).snowDepthChanges[1];
  assert.equal(expired.value, null);
  assert.equal(expired.start.snowDepth.sourceUrl, null);
  assert.equal(expired.zeroAssumedAt, null);
  assert.equal(expired.observedSpan, null);

  await update.bind(7, 4, 'observed', station, at - 72 * HOUR).run();
  assert.deepEqual((await latest()).snowDepthChanges.map(change => change.value), [null, 0]);
  await update.bind(0, 4, 'observed', station, at).run();
  assert.equal((await latest()).snowDepthChanges[1].value, null);
  await update.bind(null, 8, 'no_phenomenon', station, at).run();
  const dry = (await latest()).snowDepthChanges[1];
  assert.equal(dry.end.snowDepth.state, 'no_phenomenon');
  assert.equal(dry.value, null);
  assert.equal(dry.zeroAssumedAt, null);
  assert.equal(dry.observedSpan, null);
});

test('only actual missing endpoints can assume zero; partial spans use two distinct usable observations', async t => {
  const db = await database(t);
  const at = Date.UTC(2026, 10, 30);
  const time = (hours: number) => at + hours * HOUR;
  const station = '48141';
  const insert = db.prepare(`INSERT OR REPLACE INTO observations
    (station_id,observed_at,snow_depth,snow_depth_quality,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,?,?,?,'missing','{}',?,?)`);
  const depth = (hours: number, cm: number | null, quality: number | null, state: string) =>
    insert.bind(station, time(hours), cm, quality, state, at, at);
  const threeDays = async () => (await new SnowData(db, 'https://powder.example', 'ja', at).latest(station)).snowDepthChanges[0];
  await db.batch([
    depth(-73, 200, 8, 'observed'), depth(-72, null, 1, 'missing'), depth(-71, 30, 4, 'observed'),
    depth(-70, 0, 5, 'observed'), depth(-1, null, 8, 'no_phenomenon'), depth(0, null, 1, 'missing'),
  ]);
  let change = await threeDays();
  assert.deepEqual([change.value, change.zeroAssumedAt, change.observedSpan], [null, null, null]);
  await depth(-2, 8, 8, 'observed').run();
  change = await threeDays();
  assert.equal(change.value, null);
  assert.equal(change.zeroAssumedAt, null);
  assert.equal(change.observedSpan.value, 8);
  assert.equal(change.observedSpan.start.observedAt, new Date(time(-70)).toISOString());
  assert.equal(change.observedSpan.start.snowDepth.quality, 5);
  assert.equal(change.observedSpan.end.observedAt, new Date(time(-2)).toISOString());

  await depth(0, 0, 8, 'observed').run();
  change = await threeDays();
  assert.equal(change.value, 0);
  assert.equal(change.zeroAssumedAt, 'start');
  assert.equal(change.start.snowDepth.value, null);
  assert.equal(change.start.snowDepth.quality, 1);
  assert.match(change.start.snowDepth.sourceUrl, /snc00_/);
  for (const [cm, quality, state] of [[5, 4, 'observed'], [null, 8, 'no_phenomenon'],
    [null, null, 'out_of_season'], [null, 0, 'not_observed']] as const) {
    await depth(-72, cm, quality, state).run();
    change = await threeDays();
    assert.deepEqual([change.value, change.zeroAssumedAt, change.observedSpan], [null, null, null]);
  }
});

test('a publication between endpoint and span reads applies to the whole station response', async t => {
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
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => ({
        all: async () => {
          const result = await db.prepare(sql).bind(...params).all();
          if (sql.includes('FROM observations') && ++reads === 1) {
            await db.batch([depth(-168, 20, 5), depth(-72, null, 1, 'missing'), depth(-71, 7, 5), depth(0, 11, 8)]);
          }
          return result;
        },
      }),
    }),
  };
  const result = await new SnowData(publishingDb, 'https://powder.example', 'ja', now).latest(station);
  const [threeDays, sevenDays] = result.snowDepthChanges;
  assert.equal(reads, 2);
  assert.equal(result.observation.observedAt, new Date(now).toISOString());
  assert.equal(result.observation.snowDepth.value, 11);
  assert.deepEqual([threeDays.start.snowDepth.state, threeDays.zeroAssumedAt, threeDays.value], ['missing', 'start', 11]);
  assert.equal(threeDays.observedSpan.value, 4);
  assert.equal(threeDays.observedSpan.start.observedAt, new Date(now - 71 * HOUR).toISOString());
  assert.deepEqual(threeDays.observedSpan.end, threeDays.end);
  assert.deepEqual([sevenDays.value, sevenDays.zeroAssumedAt, sevenDays.observedSpan], [-9, null, null]);
});

test('Web cache keys track observation minutes, hourly freshness, retention and daily reporting boundaries', async t => {
  const db = await database(t);
  const observedAt = Date.UTC(2026, 10, 30);
  const station = '48141';
  const origin = 'https://powder.example';
  await db.prepare(`INSERT INTO observations
    (station_id,observed_at,snow_depth_status,snowfall_24h,snowfall_24h_quality,snowfall_24h_status,extras,fetched_at,published_at)
    VALUES(?,?,'missing',7,8,'observed','{}',?,?)`).bind(station, observedAt, observedAt, observedAt).run();
  const dataAt = (now: number) => new SnowData(db, origin, 'ja', now);
  const keyAt = async (path: string, now: number) =>
    (await cacheKey({ DB: db } as Env, new URL(path, origin), 'html', now)).url;

  const latestPath = '/stations/' + station;
  const nextMinute = observedAt + 71 * 60_000;
  for (const path of [latestPath, '/en' + latestPath + '/hourly.md?hours=72', latestPath + '/statistics',
    '/regions/nagano', '/rankings', '/en/regions/nagano/rankings/snowfall/24h.md']) {
    assert.equal(await keyAt(path, nextMinute - 2), await keyAt(path, nextMinute - 1));
    assert.notEqual(await keyAt(path, nextMinute - 1), await keyAt(path, nextMinute));
  }
  for (const path of ['/stations', '/en/regions.md', latestPath + '/daily']) {
    assert.equal(await keyAt(path, nextMinute - 1), await keyAt(path, nextMinute));
  }
  const dayStart = Date.parse('2026-11-30T00:00:00+09:00');
  const seasonUpdate = dayStart + 5 * HOUR + 15 * 60_000;
  for (const path of [latestPath, '/en' + latestPath + '.md']) {
    assert.notEqual(await keyAt(path, seasonUpdate - 1), await keyAt(path, seasonUpdate));
  }
  assert.notEqual(await keyAt(latestPath + '/daily', dayStart - 1), await keyAt(latestPath + '/daily', dayStart));
  const freshEnd = observedAt + 90 * 60_000;
  const stateAt = async (now: number) => (await dataAt(now).latest(station))?.observation.snowfall24h.freshness;
  assert.equal(await stateAt(freshEnd), 'fresh');
  assert.equal(await stateAt(freshEnd + 1), 'delayed');
  assert.notEqual(await keyAt(latestPath, freshEnd - 1), await keyAt(latestPath, freshEnd));
  assert.notEqual(await keyAt(latestPath, freshEnd), await keyAt(latestPath, freshEnd + 1));

  const rankedThrough = observedAt + 120 * 60_000;
  const rankingsPath = '/rankings/snowfall/24h';
  assert.equal((await dataAt(rankedThrough).rankings()).eligible, 1);
  assert.equal((await dataAt(rankedThrough + 1).rankings()).eligible, 0);
  assert.notEqual(await keyAt(rankingsPath, rankedThrough), await keyAt(rankingsPath, rankedThrough + 1));

  const nextPublication = observedAt + HOUR + 55 * 60_000;
  const lastHour = async (now: number) => (await dataAt(now).history(station, 1))?.observations[0].observedAt;
  assert.equal(await lastHour(nextPublication - 1), new Date(observedAt).toISOString());
  assert.equal(await lastHour(nextPublication), new Date(observedAt + HOUR).toISOString());
  assert.notEqual(await keyAt(latestPath + '/hourly', nextPublication - 1), await keyAt(latestPath + '/hourly', nextPublication));

  const expires = observedAt + 14 * 24 * HOUR;
  assert.equal(await stateAt(expires - 1), 'stale');
  assert.equal(await stateAt(expires), 'missing');
  assert.notEqual(await keyAt(latestPath, expires - 1), await keyAt(latestPath, expires));
});
