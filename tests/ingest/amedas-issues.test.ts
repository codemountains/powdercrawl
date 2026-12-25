import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { scheduledHourlySnowfall } from '../../apps/worker/src/ingest/hourly/snowfall.ts';
import { runBackfill } from '../../scripts/backfill/run.mjs';
import { database } from '../support/database.ts';

const hour = Date.parse('2026-12-25T17:00:00+09:00');
const minute = 60_000;

async function setup(t: TestContext) {
  const db = await database(t);
  await db.prepare('UPDATE weather_start SET first_hour=?').bind(hour).run();
  const map = {
    '48141': { temp: [0.6, 0], snow1h: [1, 0] },
    '50066': { temp: [-4.9, 0], humidity: [102, 0] as unknown[] },
    '20356': { snow1h: [0, 0] as unknown[] },
  };
  const original = fetch;
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'www.jma.go.jp') return original(input, init);
    requests.push(url.pathname);
    return Response.json(map);
  });
  t.mock.method(Date, 'now', () => hour + 2 * HOUR);
  const backfill = () => runBackfill({ DB: db }, 'amedas', [hour], () => {});
  const issues = async () => {
    const { results } = await db
      .prepare(
        'SELECT dataset,partial,details,resolved_at IS NOT NULL AS resolved FROM jma_issues WHERE target=? ORDER BY id',
      )
      .bind(hour)
      .all();
    return results.map(({ details, ...row }) => ({ ...row, details: JSON.parse(details as string) }));
  };
  const weather = async (id: string) => {
    const cells = await db
      .prepare(`SELECT json_extract(readings,'$."' || ?1 || '"') AS cells
        FROM hourly_weather WHERE station_group=substr(?1,1,2) AND observed_at=?2`)
      .bind(id, hour)
      .first<string>('cells');
    return JSON.parse(cells!);
  };
  return { db, map, requests, backfill, issues, weather };
}

test('AMeDAS backfill skips preserved outliers, retries malformed fields and keeps their history', async (t) => {
  const { db, map, requests, backfill, issues, weather } = await setup(t);
  await scheduledHourlySnowfall(hour + 54 * minute, db);
  const warning = {
    dataset: 'weather',
    partial: 0,
    resolved: 0,
    details: [{ stationId: '50066', element: 'humidity', reason: 'range', raw: [102, 0] }],
  };
  assert.deepEqual(await issues(), [warning]);
  assert.deepEqual(await weather('50066'), [-4.9, 0, null, null, null, null, 102, 0]);
  assert.equal((await backfill()).skipped, 1);
  assert.equal(requests.length, 1);

  map['50066'].humidity = ['invalid', 0];
  await scheduledHourlySnowfall(hour + HOUR + 7 * minute, db);
  const partial = {
    dataset: 'weather',
    partial: 1,
    resolved: 0,
    details: [{ stationId: '50066', element: 'humidity', reason: 'format', raw: ['invalid', 0] }],
  };
  assert.deepEqual(await weather('50066'), [-4.9, 0]);
  assert.deepEqual(await weather('48141'), [0.6, 0]);
  assert.equal((await backfill()).failed, 1);
  assert.equal(requests.length, 3);
  assert.deepEqual(await issues(), [{ ...warning, resolved: 1 }, partial]);

  map['50066'].humidity = [98, 0];
  assert.equal((await backfill()).completed, 1);
  assert.deepEqual(await weather('50066'), [-4.9, 0, null, null, null, null, 98, 0]);
  assert.deepEqual(await issues(), [
    { ...warning, resolved: 1 },
    { ...partial, resolved: 1 },
  ]);
  assert.equal((await backfill()).skipped, 1);
  assert.equal(requests.length, 4);
});

test('scheduled AMeDAS recovery repairs partial snowfall even with both digests present', async (t) => {
  const { db, map, requests, issues, backfill } = await setup(t);
  map['50066'].humidity = [99, 0];
  map['20356'].snow1h = [2];
  await scheduledHourlySnowfall(hour + 54 * minute, db);
  const snow = (id: string) =>
    db
      .prepare('SELECT value,quality,state FROM hourly_snowfall WHERE station_id=? AND observed_at=?')
      .bind(id, hour)
      .first();
  assert.deepEqual(await snow('48141'), { value: 1, quality: 0, state: 'observed' });
  assert.deepEqual(await snow('20356'), { value: null, quality: null, state: 'missing' });
  assert.ok(
    await db
      .prepare(`SELECT 1 FROM hourly_snowfall_ingests s JOIN hourly_weather_ingests w USING (observed_at)
        WHERE observed_at=? AND s.digest IS NOT NULL AND w.digest IS NOT NULL`)
      .bind(hour)
      .first(),
  );
  const partial = {
    dataset: 'snow1h',
    partial: 1,
    resolved: 0,
    details: [{ stationId: '20356', element: 'snow1h', reason: 'format', raw: [2] }],
  };
  assert.deepEqual(await issues(), [partial]);

  // Make the affected hour the oldest candidate in the scheduled 24-hour recovery window.
  map['20356'].snow1h = [2, 0];
  await scheduledHourlySnowfall(hour + 23 * HOUR + 27 * minute, db);
  assert.deepEqual(await snow('20356'), { value: 2, quality: 0, state: 'observed' });
  assert.deepEqual(await issues(), [{ ...partial, resolved: 1 }]);
  assert.equal((await backfill()).skipped, 1);
  assert.deepEqual(requests, Array(2).fill('/bosai/amedas/data/map/20261225170000.json'));
});

test('large malformed fields are stored in parts without blocking other stations or later repairs', async (t) => {
  const { db, map, backfill, weather } = await setup(t);
  // The upstream file fits the download bound, but embedding its fields as
  // escaped JSON in one D1 row would exceed the storage limit.
  const malformed = ['"'.repeat(510_000), 0];
  map['50066'].humidity = malformed;
  map['20356'].snow1h = ['a'.repeat(550_000)];
  assert.equal((await backfill()).failed, 1);
  assert.equal((await weather('48141'))[0], 0.6);
  const parts = await db
    .prepare("SELECT details FROM jma_issues WHERE dataset='weather' ORDER BY part")
    .all<{ details: string }>();
  assert.ok(parts.results.length > 1);
  const json = parts.results.map((row) => JSON.parse(row.details)[0].raw).join('');
  assert.deepEqual(JSON.parse(json), malformed);
  map['50066'].humidity = [95, 0];
  map['20356'].snow1h = [1, 0];
  assert.equal((await backfill()).completed, 1);
  assert.equal(await db.prepare('SELECT count(*) FROM jma_issues WHERE resolved_at IS NULL').first('count(*)'), 0);
});
