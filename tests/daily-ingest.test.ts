import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { DAY, dailySourceUrl, HOUR, JST, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';
import { scheduledDaily, scheduledDailyPrecipitation } from '../apps/worker/src/ingest/daily';
import { scheduledIngestion } from '../apps/worker/src/ingest/hourly/schedule';

import { applyMigrations } from './support/migrations.mjs';

const root = new URL('../', import.meta.url);
const day = Date.parse('2026-11-29T00:00:00+09:00');
const ids = ['11016', '14163', '20356', '48141'];

test('published midnight migration, daily sources, retries, corrections and retention', async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response() } }',
      d1Databases: ['DB'],
      r2Buckets: ['RAW'],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const raw = await mf.getR2Bucket('RAW');
  const env = { DB: db, RAW: raw };
  async function migration(file: string) {
    const sql = await readFile(new URL('migrations/' + file, root), 'utf8');
    await db.batch(splitSql(sql).map((statement) => db.prepare(statement)));
  }
  await db
    .prepare("CREATE TABLE stations(id TEXT PRIMARY KEY, is_active INTEGER DEFAULT 1, snow_id TEXT DEFAULT '1')")
    .run();
  await db.prepare('CREATE TABLE station_master(id INTEGER PRIMARY KEY)').run();
  await db.batch(ids.map((id) => db.prepare('INSERT INTO stations(id) VALUES(?)').bind(id)));
  await migration('0001_initial.sql');
  await migration('0004_web_revision.sql');
  const midnight = jstDayStart(Date.now()) - DAY;
  const periods = Array(24).fill(null);
  periods.splice(12, 4, 4, 8, 11, 5);
  for (const stamp of [midnight, midnight + HOUR]) {
    await db.prepare('INSERT INTO ingest_hours VALUES (?,?,?)').bind(stamp, '{"mxsnc":{},"sndall":{}}', stamp).run();
    await db
      .prepare(`INSERT INTO observations VALUES ('11016',?,3,8,4,8,'observed','observed',?,?,?)`)
      .bind(stamp, JSON.stringify({ mxsnc: [6, 8, 17, 5, 8], sndall: periods }), stamp, stamp)
      .run();
  }
  await migration('0005_daily.sql');
  await migration('0006_season.sql');
  await migration('0007_hourly_snowfall.sql');
  await migration('0012_precipitation.sql');
  await migration('0014_weather.sql');
  await migration('0015_obsdl.sql');
  assert.deepEqual(
    (
      await db
        .prepare(`SELECT day,source_kind,snow_depth_max,snowfall_24h_max,
    snowfall_24h_max_quality FROM daily_observations`)
        .all()
    ).results,
    [
      {
        day: midnight - DAY,
        source_kind: 'hourly',
        snow_depth_max: 6,
        snowfall_24h_max: 11,
        snowfall_24h_max_quality: 5,
      },
    ],
  );
  await db.prepare('DELETE FROM daily_observations').run();

  const revision = () => db.prepare('SELECT version FROM web_revision WHERE id=1').first<number>('version');
  const startingVersion = (await revision())!;
  let enabled = false;
  let corrected = false;
  let oldFile = false;
  let fetches = 0;
  let pauseNextSnow: (() => Promise<void>) | undefined;
  const log = t.mock.method(console, 'log', () => {});
  const lastUsage = () => JSON.parse(log.mock.calls.at(-1)!.arguments[0]);
  const nativeFetch = fetch;
  t.mock.method(globalThis, 'fetch', async (request: string | Request, init?: RequestInit) => {
    const url = new URL(typeof request === 'string' ? request : request.url);
    if (url.hostname !== 'www.data.jma.go.jp') return nativeFetch(request, init);
    fetches++;
    const match = /\/(mxsnc|sndall)(\d{4})\.csv$/.exec(url.pathname)!;
    if (match[2] === '0801') return new Response(null, { status: 404 });
    assert.equal(match[2], '1129');
    if (!enabled && match[1] === 'sndall') return new Response(null, { status: 503 });
    const file = await readFile(new URL(`tests/fixtures/jma/20261129-${match[1]}.csv`, root), 'latin1');
    const rows = file
      .trimEnd()
      .split('\r\n')
      .map((line) => {
        const cells = line.split(',');
        if (oldFile && cells[0] === '48141') cells[4] = '2025';
        if (corrected && match[1] === 'sndall' && cells[0] === '48141') {
          cells[35] = '7';
          cells[36] = '5';
        }
        return cells.join(',');
      });
    if (match[1] === 'sndall' && pauseNextSnow) {
      const pause = pauseNextSnow;
      pauseNextSnow = undefined;
      await pause();
    }
    return new Response(Buffer.from(rows.join('\r\n'), 'latin1'));
  });
  const scheduled = day + DAY + 5.25 * HOUR;
  const rowsForDay = () =>
    db
      .prepare(`SELECT station_id,snow_depth_max,snow_depth_max_status,
    snowfall_24h_max,snowfall_24h_max_quality,source_kind FROM daily_observations WHERE day=? ORDER BY station_id`)
      .bind(day)
      .all();
  await assert.rejects(scheduledDaily(scheduled, { ...env, RAW_WRITES_ENABLED: 'false' }), /R2 operations suspended/);
  assert.deepEqual([lastUsage().r2Gets, lastUsage().r2Puts, fetches], [0, 0, 0]);
  const failures = () =>
    db
      .prepare("SELECT detail FROM ingest_events WHERE outcome='daily_failed' AND observed_at=? ORDER BY event_at")
      .bind(day)
      .all<{ detail: string }>();
  assert.match((await failures()).results[0].detail, /RAW_WRITES_ENABLED/);
  await assert.rejects(scheduledDaily(scheduled, env), /503/);
  assert.equal((await rowsForDay()).results.length, 0);
  assert.equal(await revision(), startingVersion);
  // Recreate the legacy midnight marker left by an interrupted morning check.
  const today = day + DAY;
  await db.prepare('UPDATE daily_staging SET checked_for=?').bind(today).run();
  await db
    .prepare('INSERT INTO daily_ingests VALUES (?,?,?)')
    .bind(day - DAY, today, '{}')
    .run();
  await migration('0010_daily_publication_checks.sql');
  assert.equal(
    await db
      .prepare('SELECT checked_for FROM daily_ingests WHERE day=?')
      .bind(day - DAY)
      .first('checked_for'),
    today + 5 * HOUR,
  );
  enabled = true;
  oldFile = true;
  await assert.rejects(scheduledDaily(scheduled + HOUR / 6, env), /wrong observation time/);
  assert.deepEqual([lastUsage().r2Gets, lastUsage().r2Puts, lastUsage().fetches], [1, 0, 1]);
  oldFile = false;
  await db
    .prepare(`CREATE TRIGGER fail_daily BEFORE INSERT ON daily_ingests
    BEGIN SELECT RAISE(ABORT,'interrupted before daily publication'); END`)
    .run();
  await assert.rejects(scheduledDaily(scheduled + HOUR / 3, env), /interrupted before daily publication/);
  assert.equal((await rowsForDay()).results.length, 0);
  assert.equal((await raw.list()).objects.length, 2);
  assert.equal((await failures()).results.length, 4);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM daily_staging').first('n'), 2);
  await db.prepare('DROP TRIGGER fail_daily').run();
  const beforeResume = fetches;
  await scheduledDaily(scheduled + HOUR / 2, env);
  assert.equal(fetches, beforeResume);
  assert.deepEqual([lastUsage().r2Gets, lastUsage().r2Puts], [2, 0]);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM daily_staging').first('n'), 0);
  const rows = (await rowsForDay()).results;
  assert.deepEqual(
    rows.map((r) => [r.station_id, r.snow_depth_max, r.snow_depth_max_status]),
    [
      ['11016', 3, 'observed'],
      ['14163', null, 'no_phenomenon'],
      ['20356', null, 'missing'],
      ['48141', 1, 'observed'],
    ],
  );
  assert.ok(rows.every((row) => row.source_kind === 'daily'));
  assert.equal(rows[0].snowfall_24h_max, 3);
  assert.equal((await raw.list()).objects.length, 2);
  assert.equal(await revision(), startingVersion + 1);
  const successfulFetchCount = fetches;
  await scheduledDaily(scheduled + HOUR / 2, env);
  await scheduledDaily(scheduled + HOUR, env); // legacy 06:15 delivery shares the 05 JST check
  assert.equal(fetches, successfulFetchCount);

  corrected = true;
  enabled = false;
  const afternoon = scheduled + 8 * HOUR;
  await assert.rejects(scheduledDaily(afternoon, env), /503/);
  enabled = true;
  await scheduledDaily(afternoon + HOUR / 6, env);
  assert.deepEqual([lastUsage().fetches, lastUsage().r2Gets], [1, 1]);
  await scheduledDaily(afternoon + HOUR / 3, env);
  assert.equal(lastUsage().fetches, 0);
  assert.deepEqual((await rowsForDay()).results.at(-1), {
    station_id: '48141',
    snow_depth_max: 1,
    snow_depth_max_status: 'observed',
    snowfall_24h_max: 7,
    snowfall_24h_max_quality: 5,
    source_kind: 'daily',
  });
  assert.equal(await revision(), startingVersion + 2);
  assert.equal((await raw.list()).objects.length, 3);
  // A late 19 JST response must not undo the unchanged correction verified at 01 JST.
  corrected = false;
  const waiting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  pauseNextSnow = () => {
    waiting.resolve();
    return resume.promise;
  };
  const evening = scheduledDaily(scheduled + 14 * HOUR, env);
  await waiting.promise;
  corrected = true;
  await scheduledDaily(scheduled + 20 * HOUR, env);
  resume.resolve();
  await evening;
  assert.equal((await rowsForDay()).results.at(-1)?.snowfall_24h_max, 7);
  await scheduledDaily(scheduled + 20 * HOUR + HOUR / 6, env);
  assert.equal(lastUsage().fetches, 0);
  await scheduledDaily(scheduled + DAY + 2 * HOUR, env); // 07 JST still checks two days ago after 01 JST
  assert.equal(lastUsage().fetches, 2);
  await scheduledDaily(scheduled + 6 * DAY + 7 * HOUR, env); // seventh day's final correction check
  assert.deepEqual([lastUsage().r2Gets, lastUsage().r2Puts, lastUsage().fetches], [0, 0, 2]);
  assert.equal(await revision(), startingVersion + 2);
  assert.equal((await raw.list()).objects.length, 3);

  await scheduledIngestion('17 18 * * *', day + 30 * DAY + 3 * HOUR, env);
  assert.equal((await rowsForDay()).results.length, 4);
  await scheduledIngestion('17 18 * * *', day + 31 * DAY + 3 * HOUR, env);
  assert.equal((await rowsForDay()).results.length, 0);
  assert.equal(await db.prepare('SELECT day FROM daily_ingests WHERE day=?').bind(day).first(), null);

  const summerDay = Date.UTC(2026, 7, 1) - JST;
  await scheduledDaily(summerDay + 7 * DAY + 12.25 * HOUR, env);
  const summer = await db
    .prepare('SELECT DISTINCT snow_depth_max_status,snowfall_24h_max_status FROM daily_observations WHERE day=?')
    .bind(summerDay)
    .all();
  assert.deepEqual(summer.results, [
    { snow_depth_max_status: 'out_of_season', snowfall_24h_max_status: 'out_of_season' },
  ]);
  assert.match(dailySourceUrl('mxsnc', summerDay), /mxsnc0801\.csv$/);
});

test('official daily precipitation starts at rollout, recovers a staged file and publishes corrections', async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {}',
      d1Databases: ['DB'],
      r2Buckets: ['RAW'],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const raw = await mf.getR2Bucket('RAW');
  await applyMigrations(db);
  const env = { DB: db, RAW: raw };
  const date = Date.parse('2026-12-05T00:00:00+09:00');
  await db.prepare('UPDATE precipitation_start SET day=?').bind(date).run();
  const run = (offset: number) => scheduledDailyPrecipitation(date + DAY + offset * HOUR, env);
  const readings = () =>
    db
      .prepare("SELECT readings FROM daily_precipitation WHERE day=? AND station_group='11'")
      .bind(date)
      .first<string>('readings');
  const fixture = await readFile(new URL('tests/fixtures/jma/20261205-predaily.csv', root), 'latin1');
  const original = fetch;
  let fetches = 0;
  let correction = false;
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (request: string | Request, init?: RequestInit) => {
    const url = new URL(typeof request === 'string' ? request : request.url);
    if (url.hostname !== 'www.data.jma.go.jp') return original(request, init);
    assert.match(url.pathname, /pre_rct\/alltable\/predaily1205\.csv$/);
    fetches++;
    if (fail) return new Response(null, { status: 503 });
    return new Response(Buffer.from(correction ? fixture.replace(',,,0.5,8,', ',,,0.0,5,') : fixture, 'latin1'));
  });
  await run(1);
  assert.equal(fetches, 0);
  await db
    .prepare(`CREATE TRIGGER stop_rain BEFORE INSERT ON daily_precipitation_ingests
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
    .run();
  await assert.rejects(run(5), /interrupted/);
  assert.equal(await readings(), null);
  assert.equal(fetches, 1);
  assert.equal((await raw.list()).objects.length, 1);
  await db.prepare('DROP TRIGGER stop_rain').run();
  await run(5.25);
  await run(5.5);
  assert.equal(fetches, 1);
  assert.deepEqual(JSON.parse((await readings())!), { '11001': [0.5, 8] });
  assert.deepEqual(
    JSON.parse(
      (await db
        .prepare("SELECT readings FROM daily_precipitation WHERE station_group='48' AND day=?")
        .bind(date)
        .first<string>('readings'))!,
    ),
    { '48141': [1.5, 8] },
  );
  fail = true;
  await assert.rejects(run(13), /503/);
  assert.deepEqual(JSON.parse((await readings())!), { '11001': [0.5, 8] });
  fail = false;
  correction = true;
  await run(13.25);
  assert.deepEqual(JSON.parse((await readings())!), { '11001': [0, 5] });
  assert.equal((await raw.list()).objects.length, 2);
  await scheduledIngestion('17 18 * * *', date + 30 * DAY + 3 * HOUR, env);
  assert.ok(await readings());
  await scheduledIngestion('17 18 * * *', date + 31 * DAY + 3 * HOUR, env);
  assert.equal(await readings(), null);
});
