import assert from 'node:assert/strict';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { upperAirStations } from '@powdercrawl/snow-data/stations/upper-air';
import { database } from '../support/database';

test('upper-air rounds keep a common time, expose gaps and retain precision independently of the snow network', async (t) => {
  const db = await database(t);
  const stations = await db
    .prepare(
      'SELECT wmo_id AS wmoId,bulletin_number AS number,name AS ja,name_en AS en,latitude,longitude FROM upper_air_stations ORDER BY bulletin_number',
    )
    .all();
  assert.deepEqual(stations.results, upperAirStations);
  const ref = Date.parse('2026-12-17T00:00:00Z');
  const previous = ref - 12 * HOUR;
  const query = new SnowData(db, 'https://example.org', 'en', ref + HOUR);
  const version = () => db.prepare('SELECT version,upper_air_version FROM web_revision WHERE id=1').first();
  const before = await version();
  const empty = await query.upperAirObservations();
  assert.equal(empty.expectedStations, 16);
  assert.equal(empty.receivedStations, 0);
  assert.equal(empty.referenceAt, jstTimestamp(ref));
  assert.ok(empty.stations.every((s) => s.status === 'not_received' && !s.source && !s.levels.length));
  const report =
    db.prepare(`INSERT INTO upper_air_reports(report_id,wmo_id,reference_at,launch_at,bulletin,bbb,update_sequence,cache_modified_at,source_url,fetched_at,body_digest)
    VALUES(?,?,?,?,?,'',0,?,'https://example.org/observation',?,'digest')`);
  const current = db.prepare(
    'INSERT INTO upper_air_current(reference_at,wmo_id,report_id,published_at) VALUES (?,?,?,?)',
  );
  await db.batch([
    db.prepare('INSERT INTO upper_air_start VALUES(1,?)').bind(previous),
    report.bind('old', '47418', previous, null, 'IUKC62RJTD', previous + 1, previous + 2),
    current.bind(previous, '47418', 'old', previous + 3),
  ]);
  const fallback = await query.upperAirObservations();
  assert.equal(fallback.referenceAt, jstTimestamp(previous));
  assert.equal(fallback.latestScheduledAt, empty.referenceAt);
  assert.equal((await query.upperAirObservations('2026-12-17T09:00:00+09:00')).receivedStations, 0);
  const launch = ref - 1785_000;
  await db.batch([
    report.bind('new', '47412', ref, launch, 'IUSC61RJTD', ref + 1, ref + 2),
    db.prepare(
      "INSERT INTO upper_air_levels VALUES ('new',850,248,27155,1479,178,76,23891),('new',700,NULL,NULL,2990,0,0,27315)",
    ),
    current.bind(ref, '47412', 'new', ref + 3),
  ]);
  const snapshot = await query.upperAirObservations();
  assert.equal(snapshot.receivedStations, 1);
  const site = snapshot.stations.find((s) => s.wmoStationId === '47412')!;
  assert.equal(site.name, 'Sapporo');
  assert.equal(site.url, 'https://example.org/en/upper-air/47412#sounding-2026-12-17-09');
  const past = await query.upperAirObservations('2026-12-16T21:00:00+09:00');
  assert.equal(
    past.stations.find((s) => s.wmoStationId === '47418')?.url,
    'https://example.org/en/upper-air/47418#sounding-2026-12-16-21',
  );
  assert.equal(site.source?.sha256, 'new');
  assert.equal(site.launchAt, '2026-12-17T08:30:15+09:00');
  assert.deepEqual(site.levels[0], {
    pressureHpa: 850,
    status: 'reported',
    levelAt: '2026-12-17T08:34:23+09:00',
    temperatureC: -1.6,
    dewPointC: -34.24,
    relativeHumidityPercent: 6.2,
    geopotentialHeightGpm: 1479,
    windDirectionDeg: 178,
    windSpeedMs: 7.6,
  });
  assert.equal(site.levels[1].status, 'missing');
  assert.equal(site.levels[1].temperatureC, null);
  assert.equal(site.levels[1].dewPointC, 0);
  assert.equal(site.levels[1].relativeHumidityPercent, null);
  assert.equal(site.levels[2].dewPointC, null);
  assert.equal(site.levels[2].relativeHumidityPercent, null);
  assert.equal(site.levels[1].windSpeedMs, 0);
  assert.equal(site.levels[2].status, 'level_absent');
  await db
    .prepare("UPDATE upper_air_current SET published_at=? WHERE report_id='new'")
    .bind(ref + HOUR)
    .run();
  const republished = (await query.upperAirObservations()).stations.find((s) => s.wmoStationId === '47412')!;
  assert.equal(republished.source?.publishedAt, jstTimestamp(ref + HOUR));
  assert.deepEqual(republished.levels, site.levels);
  assert.equal(snapshot.stations.find((s) => s.wmoStationId === '47418')?.status, 'not_received');
  const history = await query.upperAirHistory('47412', 7, 850);
  assert.ok(history);
  assert.equal(history.observations.length, 14);
  assert.deepEqual(history.observations.at(-1)?.levels, [site.levels[0]]);
  assert.equal(history.observations.at(-2)?.status, 'not_received');
  assert.equal(history.observations.at(-3)?.status, 'before_start');
  await db
    .prepare("UPDATE upper_air_levels SET dew_point_centi_k=? WHERE report_id='new' AND pressure_hpa=850")
    .bind(12300)
    .run();
  const outOfRange = (await query.upperAirHistory('47412', 1, 850))!.observations.at(-1)!.levels[0];
  assert.equal(outOfRange.relativeHumidityPercent, null);
  assert.equal(outOfRange.status, 'reported');
  await db
    .prepare("UPDATE upper_air_levels SET dew_point_centi_k=NULL WHERE report_id='new' AND pressure_hpa=850")
    .run();
  const missingDew = (await query.upperAirHistory('47412', 1, 850))!.observations.at(-1)!.levels[0];
  assert.equal(missingDew.status, 'missing');
  assert.equal(missingDew.temperatureC, -1.6);
  assert.equal(missingDew.relativeHumidityPercent, null);
  await db.prepare('INSERT INTO upper_air_listing_failures VALUES (?)').bind(ref).run();
  const outage = await query.upperAirObservations();
  assert.equal(outage.receivedStations, 1);
  assert.equal(outage.stations.filter((s) => s.status === 'unavailable').length, 15);
  await db.prepare('DELETE FROM upper_air_listing_failures').run();
  assert.equal((await query.upperAirObservations('2026-12-17T09:00:00.0+09:00')).receivedStations, 1);
  const after = await version();
  assert.equal(after?.version, before?.version);
  assert.notEqual(after?.upper_air_version, before?.upper_air_version);
  assert.equal(await query.upperAirHistory('48141'), null);
  assert.ok(query.rowsRead > 0);
  assert.equal(
    (await new SnowData(db, 'https://example.org', 'ja', ref + 7 * 24 * HOUR).upperAirObservations()).receivedStations,
    0,
  );
  for (const input of [
    '2026-12-17',
    '2026-12-17T01:00:00Z',
    '2026-12-17T12:00:00Z',
    '2026-12-10T00:00:00Z',
    'not-a-date',
  ]) {
    await assert.rejects(query.upperAirObservations(input), RangeError);
  }
  await assert.rejects(query.upperAirHistory('47412', 8), RangeError);
  await assert.rejects(query.upperAirObservations(undefined, 925), RangeError);
});
