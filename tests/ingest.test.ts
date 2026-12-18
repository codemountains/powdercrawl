import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { observationRows, parseCsv } from '@powdercrawl/snow-data/jma/csv';
import { canBeSuspended, HOUR, kinds, sourceUrl } from '@powdercrawl/snow-data/jma/source';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';
import { ingestHour } from '../apps/worker/src/ingest/hourly/observations';
import { scheduledIngestion } from '../apps/worker/src/ingest/hourly/schedule';

const midnight = Date.parse('2026-11-30T00:00:00+09:00');
const hourlyCron = '0,5,10,53,55 * * * *';
const recoveryCron = '7,20,27,30,40,47,50,54 * * * *';
const minute = 60_000;
const stations = new Set(['11016', '20356', '48141']);
const root = new URL('../', import.meta.url);
const fixtures = new Map(
  await Promise.all(
    kinds.map(
      async (kind) => [kind, await readFile(new URL(`tests/fixtures/jma/202611300000-${kind}.csv`, root))] as const,
    ),
  ),
);

test('Shift_JIS products, 24:00 JST, quality and upstream suspension', () => {
  const files = kinds.map((kind) => ({
    kind,
    rows: parseCsv(kind, Uint8Array.from(fixtures.get(kind)!).buffer, midnight, stations),
    fetchedAt: midnight,
  }));
  const rows = observationRows(stations, files);
  const wakkanai = rows.find((row) => row.stationId === '11016')!;
  assert.deepEqual(wakkanai.snowDepth, { value: 2, quality: 8, state: 'observed' });
  assert.deepEqual(wakkanai.snowfall24h, { value: 3, quality: 8, state: 'observed' });
  assert.deepEqual(rows.find((row) => row.stationId === '48141')?.snowDepth, {
    value: 0,
    quality: 8,
    state: 'observed',
  });
  const missing = rows.find((row) => row.stationId === '20356')!;
  assert.deepEqual(missing.snowDepth, { value: null, quality: 1, state: 'missing' });
  assert.deepEqual(missing.snowfall24h, { value: null, quality: 1, state: 'missing' });
  assert.throws(
    () => parseCsv('preall', Uint8Array.from(fixtures.get('preall')!).buffer, midnight + HOUR, stations),
    /wrong observation time/,
  );
  assert.throws(
    () => parseCsv('snc', Uint8Array.from(fixtures.get('snc')!).buffer, midnight, new Set(['00000'])),
    /no matching stations/,
  );
  assert.match(sourceUrl('snc', midnight), /snc00_202611300000\.csv$/);
  assert.equal(canBeSuspended('snc', midnight), false);
  const summer = Date.parse('2026-08-01T12:00:00+09:00');
  assert.equal(canBeSuspended('sndall', summer), true);
  assert.equal(canBeSuspended('preall', summer), false);
  assert.equal(
    observationRows(
      stations,
      files.map((f) => ({ ...f, rows: f.kind === 'snc' ? null : f.rows })),
    )[0].snowDepth.state,
    'out_of_season',
  );
});

test('an observed absence of snow has null depth and retains JMA quality', () => {
  const source = fixtures.get('snc')!.toString('latin1');
  const [header, ...rows] = source.split('\r\n');
  const sapporo = rows.find((line) => line.startsWith('14163,'))!.split(',');
  assert.deepEqual([sapporo[3], sapporo[9], sapporo[10]], ['47412', '', '8']);
  const ids = new Set(['14163']);
  for (const [wmo, quality, expected] of [
    ['47412', '8', 'no_phenomenon'],
    ['47412', '5', 'no_phenomenon'],
    ['47412', '4', 'no_phenomenon'],
    ['47412', '1', 'missing'],
    ['', '8', 'missing'],
  ]) {
    const cells = [...sapporo];
    cells[3] = wmo;
    cells[10] = quality;
    const bytes = Uint8Array.from(Buffer.from(header + '\r\n' + cells.join(','), 'latin1')).buffer;
    const [row] = observationRows(ids, [
      { kind: 'snc', rows: parseCsv('snc', bytes, midnight, ids), fetchedAt: midnight },
      { kind: 'sndall', rows: new Map(), fetchedAt: midnight },
    ]);
    assert.deepEqual(row.snowDepth, { value: null, quality: Number(quality), state: expected });
    assert.equal(row.snowfall24h.state, 'missing');
  }
});

test('recover raw downloads, correct atomically, backfill three hours and expire data', async (t) => {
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
  let heartbeats = 0;
  const ping = async () => {
    heartbeats++;
    return { outcome: 'sent' as const };
  };
  const env = { DB: db, RAW: raw, HEARTBEAT: { ping } };
  await db
    .prepare(`CREATE TABLE stations (id TEXT PRIMARY KEY, is_active INTEGER DEFAULT 1,
    snow_id TEXT DEFAULT '1', latitude REAL, sensor_sites TEXT)`)
    .run();
  await db.prepare('CREATE TABLE station_master(id INTEGER PRIMARY KEY)').run();
  for (const file of [
    '0001_initial.sql',
    '0004_web_revision.sql',
    '0005_daily.sql',
    '0007_hourly_snowfall.sql',
    '0009_hourly_checks.sql',
    '0012_precipitation.sql',
    '0014_weather.sql',
    '0017_d1_access.sql',
    '0023_hourly_snowfall_readings.sql',
  ]) {
    const migration = await readFile(new URL('migrations/' + file, root), 'utf8');
    await db.batch(splitSql(migration).map((sql) => db.prepare(sql)));
  }
  await db.batch([...stations].map((id) => db.prepare('INSERT INTO stations(id) VALUES (?)').bind(id)));

  await db.prepare("INSERT INTO stations(id,snow_id) VALUES('11001',NULL)").run();
  await db.prepare('UPDATE precipitation_start SET first_hour=? WHERE id=1').bind(midnight).run();
  await db.prepare('UPDATE weather_start SET first_hour=?').bind(midnight).run();
  let unavailable = true;
  let correction = false;
  const requested: string[] = [];
  const original = fetch;
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'www.data.jma.go.jp') return original(input, init);
    const [, kind, stamp] = url.pathname.match(/\/(\w+)00_(\d{12})\.csv$/)!;
    requested.push(kind);
    if (kind === 'gust' && unavailable) return new Response(null, { status: 503 });
    // Replace ASCII clock fields in the original Shift_JIS bytes, preserving all Japanese data.
    let data = fixtures.get(kind)!.toString('latin1');
    const time = [stamp.slice(0, 4), stamp.slice(4, 6), stamp.slice(6, 8), stamp.slice(8, 10), stamp.slice(10)].join(
      ',',
    );
    data = data.replaceAll('2026,11,29,24,00', time);
    if (kind === 'preall') {
      const lines = data.trimEnd().split('\r\n');
      const rainOnly = lines.find((line) => line.startsWith('11016,'))!.split(',');
      rainOnly[0] = '11001';
      rainOnly[25] = correction ? '0.0' : '1.5';
      data = [...lines, rainOnly.join(',')].join('\r\n');
    }
    if (kind === 'mxtemsadext' || kind === 'gust') {
      const lines = data.trimEnd().split('\r\n');
      const weather = lines.find((line) => line.startsWith('48141,'))!.split(',');
      weather[0] = '11001';
      if (kind === 'gust') weather[9] = correction ? '8.2' : '7.5';
      data = [...lines, weather.join(',')].join('\r\n');
    }
    if (correction && kind === 'snc') {
      data = data
        .split('\r\n')
        .map((row) => {
          if (!row.startsWith('48141,') && !row.startsWith('20356,')) return row;
          const cells = row.split(',');
          if (cells[0] === '48141') {
            cells[9] = '7';
            cells[10] = '5';
          } else {
            cells[10] = '0';
          }
          return cells.join(',');
        })
        .join('\r\n');
    }
    return new Response(Buffer.from(data, 'latin1'));
  });

  await assert.rejects(scheduledIngestion('0,5,10,55 * * * *', midnight + 55 * 60_000, env), /503/);
  assert.equal(await db.prepare('SELECT count(*) FROM observations').first('count(*)'), 0);
  assert.equal((await raw.list()).objects.length, 7);
  await t.test('a failed D1 error record keeps the upstream error and known usage', async (t) => {
    await db
      .prepare(`CREATE TRIGGER reject_failure BEFORE INSERT ON ingest_events
      WHEN NEW.outcome='failed' BEGIN SELECT RAISE(ABORT, 'cannot record failure'); END`)
      .run();
    const log = t.mock.method(console, 'log', () => {});
    try {
      await assert.rejects(scheduledIngestion('0,5,10,55 * * * *', midnight + 55 * 60_000, env), /gust: JMA HTTP 503/);
      assert.equal(log.mock.callCount(), 1);
      const usage = JSON.parse(log.mock.calls[0].arguments[0]);
      assert.equal(usage.operation, 'hourly');
      assert.equal(usage.outcome, 'failed');
      assert.equal(usage.usageComplete, false);
      assert.ok(usage.rowsRead >= stations.size);
      assert.equal(usage.d1Statements, 2);
      assert.equal(usage.fetches, 1);
    } finally {
      await db.prepare('DROP TRIGGER reject_failure').run();
    }
  });
  unavailable = false;
  requested.length = 0;
  // Fail inside the D1 batch after all eight objects reached R2. Both observation
  // inserts and the publication event must roll back with the failed manifest write.
  await db
    .prepare(`CREATE TRIGGER fail_publication BEFORE INSERT ON ingest_hours
    BEGIN SELECT RAISE(ABORT, 'interrupted before publication'); END`)
    .run();
  await t.test("a rejected publication keeps earlier reads and the subsequent failure record's writes", async (t) => {
    const log = t.mock.method(console, 'log', () => {});
    await assert.rejects(
      scheduledIngestion('0,5,10,55 * * * *', midnight + HOUR, env),
      /interrupted before publication/,
    );
    assert.equal(log.mock.callCount(), 1);
    const usage = JSON.parse(log.mock.calls[0].arguments[0]);
    assert.equal(usage.usageComplete, false);
    assert.equal(usage.operation, 'retry');
    assert.equal(usage.outcome, 'failed');
    assert.ok(usage.rowsRead >= stations.size && usage.rowsWritten > 0);
  });
  assert.deepEqual(requested, ['gust']);
  assert.equal((await raw.list()).objects.length, 8);
  assert.equal(await db.prepare('SELECT count(*) n FROM observations').first('n'), 0);
  assert.equal(await db.prepare('SELECT count(*) n FROM ingest_hours').first('n'), 0);
  await db.prepare('DROP TRIGGER fail_publication').run();
  requested.length = 0;
  // Neither an upstream failure nor a rolled-back publication reports success.
  assert.equal(heartbeats, 0);
  await scheduledIngestion('0,5,10,55 * * * *', midnight + HOUR + 5 * 60_000, env);
  assert.deepEqual(requested, []);
  assert.equal(heartbeats, 1);
  // An hour that is already published has nothing new to report.
  await scheduledIngestion('0,5,10,55 * * * *', midnight + HOUR + 10 * 60_000, env);
  assert.equal(heartbeats, 1);
  assert.deepEqual((await db.prepare('SELECT outcome FROM ingest_events ORDER BY event_at').all()).results, [
    { outcome: 'failed' },
    { outcome: 'failed' },
    { outcome: 'published' },
  ]);
  assert.equal(await db.prepare('SELECT count(*) FROM observations').first('count(*)'), 3);
  const unchanged = await ingestHour(env, midnight, { refresh: true });
  assert.equal(unchanged.rowsWritten, 0);
  // Files matching the published digests are neither parsed nor checked against the station master.
  assert.equal(unchanged.stations, 0);
  assert.equal(unchanged.d1Statements, 1);
  correction = true;
  const revised = await ingestHour(env, midnight, { refresh: true });
  assert.equal(revised.r2Puts, 3);
  assert.equal(revised.stations, stations.size + 1);
  // Three changed files parse concurrently but share one station read: the slot, the station master,
  // then a publication batch of eight statements.
  assert.equal(revised.d1Statements, 10);
  await t.test('D1 preserves both snow measurements and per-product extras', async () => {
    const select = db.prepare(`SELECT snow_depth, snow_depth_quality, snow_depth_status,
      snowfall_24h, snowfall_24h_quality, snowfall_24h_status FROM observations WHERE station_id=? AND observed_at=?`);
    assert.deepEqual(await select.bind('48141', midnight).first(), {
      snow_depth: 7,
      snow_depth_quality: 5,
      snow_depth_status: 'observed',
      snowfall_24h: 1,
      snowfall_24h_quality: 8,
      snowfall_24h_status: 'observed',
    });
    assert.deepEqual(await select.bind('20356', midnight).first(), {
      snow_depth: null,
      snow_depth_quality: 0,
      snow_depth_status: 'not_observed',
      snowfall_24h: null,
      snowfall_24h_quality: 1,
      snowfall_24h_status: 'missing',
    });
    const extras = await db
      .prepare('SELECT extras FROM observations WHERE station_id=? AND observed_at=?')
      .bind('48141', midnight)
      .first<string>('extras');
    const products = JSON.parse(extras!);
    assert.deepEqual(Object.keys(products).sort(), kinds.filter((kind) => kind !== 'snc').sort());
    const rain = await db
      .prepare("SELECT readings FROM hourly_precipitation WHERE station_group='11' AND observed_at=?")
      .bind(midnight)
      .first<string>('readings');
    const readings = JSON.parse(rain!);
    assert.deepEqual(Object.keys(readings), ['11001']);
    assert.deepEqual(readings['11001'].slice(0, 2), [0, 8]);
    assert.equal(await db.prepare("SELECT 1 FROM observations WHERE station_id='11001'").first(), null);
    assert.deepEqual(products.gust, [12.4, 8, '北', 8, 12, 55, 8]);
  });

  await t.test("a missing precipitation revision is recovered from the snow Worker's published raw file", async () => {
    const stale = await db
      .prepare('SELECT manifest FROM ingest_hours WHERE observed_at=?')
      .bind(midnight)
      .first('manifest');
    await db.prepare('DELETE FROM hourly_precipitation_ingests WHERE observed_at=?').bind(midnight).run();
    await db.prepare('DELETE FROM hourly_precipitation WHERE observed_at=?').bind(midnight).run();
    const recovered = await ingestHour(env, midnight);
    assert.deepEqual([recovered.fetches, recovered.r2Gets], [0, 1]);
    assert.equal(
      await db.prepare('SELECT manifest FROM ingest_hours WHERE observed_at=?').bind(midnight).first('manifest'),
      stale,
    );
    assert.equal(
      await db
        .prepare(`SELECT json_extract(readings,'$."11001"[0]') AS value
      FROM hourly_precipitation WHERE observed_at=? AND station_group='11'`)
        .bind(midnight)
        .first('value'),
      0,
    );
    assert.equal((await ingestHour(env, midnight)).rowsWritten, 0);
  });

  await t.test(
    'a non-snow station reads corrected weather extrema and restores its exact published revision',
    async () => {
      const values = () =>
        db
          .prepare(`SELECT json_extract(readings,'$."11001"') AS cells
      FROM hourly_weather_extremes WHERE station_group='11' AND observed_at=?`)
          .bind(midnight)
          .first<string>('cells');
      const latest = JSON.parse((await values())!);
      assert.deepEqual(Object.keys(latest).sort(), ['gust', 'mxtemsadext']);
      assert.deepEqual(latest.gust, [8.2, 8, '北', 8, 12, 55, 8]);
      await db.prepare('DELETE FROM hourly_weather_extreme_ingests WHERE observed_at=?').bind(midnight).run();
      await db.prepare('DELETE FROM hourly_weather_extremes WHERE observed_at=?').bind(midnight).run();
      const recovered = await ingestHour(env, midnight);
      assert.deepEqual([recovered.fetches, recovered.r2Gets], [0, 4]);
      assert.deepEqual(JSON.parse((await values())!), latest);
    },
  );

  // Simulate a day with three missing hours across midnight. Recovery should select oldest first.
  const now = midnight + 2 * HOUR;
  const missed = [midnight - 2 * HOUR, midnight - HOUR, midnight + HOUR];
  for (let hour = now - 23 * HOUR; hour < now; hour += HOUR) {
    if (!missed.includes(hour) && hour !== midnight) await ingestHour(env, hour);
  }
  for (const [i, hour] of missed.entries()) {
    await scheduledIngestion('20,30,40,50 * * * *', now + (20 + 10 * i) * 60_000, env);
    assert.equal(await db.prepare('SELECT count(*) n FROM observations WHERE observed_at=?').bind(hour).first('n'), 3);
  }
  assert.equal(await db.prepare('SELECT max(observed_at) m FROM ingest_hours').first('m'), missed.at(-1));
  const finalCheck = (hour: number) =>
    db.prepare('SELECT checked_at FROM hourly_final_checks WHERE observed_at=?').bind(hour).first<number>('checked_at');
  await t.test('a gap at :40 leaves the final correction due at :50', async () => {
    const gap = now - 4 * HOUR;
    const oldest = now - 23 * HOUR;
    await db.prepare('DELETE FROM ingest_hours WHERE observed_at=?').bind(gap).run();
    await scheduledIngestion(recoveryCron, now + 40 * minute, env);
    assert.ok(await db.prepare('SELECT 1 FROM ingest_hours WHERE observed_at=?').bind(gap).first());
    assert.equal(await finalCheck(oldest), null);
    requested.length = 0;
    await scheduledIngestion(recoveryCron, now + 50 * minute, env);
    assert.equal(requested.length, 8);
    assert.equal(await finalCheck(oldest), now + 50 * minute);
  });

  unavailable = true;
  for (const offset of [53, 55]) {
    await assert.rejects(scheduledIngestion(hourlyCron, now + offset * minute, env), /503/);
  }
  const nextHour = now + HOUR;
  for (const offset of [0, 5, 10]) {
    await assert.rejects(scheduledIngestion(hourlyCron, nextHour + offset * minute, env), /503/);
  }
  assert.equal(
    await db.prepare('SELECT attempts FROM ingest_failures WHERE observed_at=?').bind(now).first('attempts'),
    5,
  );
  // The :20 slot recovers the delayed latest file, then :30 handles an older gap.
  const olderGap = now - 2 * HOUR;
  await db.prepare('DELETE FROM ingest_hours WHERE observed_at=?').bind(olderGap).run();
  unavailable = false;
  requested.length = 0;
  await scheduledIngestion(recoveryCron, nextHour + 20 * minute, env);
  assert.deepEqual(requested, ['gust']);
  assert.ok(await db.prepare('SELECT 1 FROM ingest_hours WHERE observed_at=?').bind(now).first());
  await scheduledIngestion(recoveryCron, nextHour + 30 * minute, env);
  assert.ok(await db.prepare('SELECT 1 FROM ingest_hours WHERE observed_at=?').bind(olderGap).first());

  await t.test('an unchanged final check is recorded once without invalidating the web cache', async () => {
    const oldest = nextHour - 23 * HOUR;
    const revision = () => db.prepare('SELECT version FROM web_revision').first('version');
    const previous = await revision();
    unavailable = true;
    await assert.rejects(scheduledIngestion(recoveryCron, nextHour + 40 * minute, env), /503/);
    assert.equal(await finalCheck(oldest), null);
    unavailable = false;
    requested.length = 0;
    await scheduledIngestion(recoveryCron, nextHour + 50 * minute, env);
    assert.equal(requested.length, 8);
    assert.equal(await finalCheck(oldest), nextHour + 50 * minute);
    assert.equal(await db.prepare('SELECT 1 FROM ingest_failures WHERE observed_at=?').bind(oldest).first(), null);
    await scheduledIngestion(recoveryCron, nextHour + 50 * minute, env);
    assert.equal(requested.length, 8);
    assert.equal(await revision(), previous);
  });

  await t.test('a concurrent revision leaves the superseded final check eligible for another slot', async (t) => {
    await ingestHour(env, midnight, { refresh: true });
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const fallback = fetch;
    let paused = false;
    t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
      const response = await fallback(input, init);
      if (input.includes('/gust00_') && !paused) {
        paused = true;
        started.resolve();
        await resume.promise;
      }
      return response;
    });
    const checkAt = midnight + 23 * HOUR + 40 * minute;
    const check = ingestHour(env, midnight, { refresh: true, finalCheckAt: checkAt });
    try {
      await started.promise;
      correction = false;
      await ingestHour(env, midnight, { refresh: true });
    } finally {
      resume.resolve();
    }
    await check;
    assert.equal(await finalCheck(midnight), null);
    await ingestHour(env, midnight, { refresh: true, finalCheckAt: checkAt + 10 * minute });
    assert.equal(await finalCheck(midnight), checkAt + 10 * minute);
    correction = true;
  });

  await t.test('hourly snowfall publishes, retries and corrects independently of CSVs', async (t) => {
    const cron = '7,20,27,30,40,47,50,54 * * * *';
    const published = () => db.prepare('SELECT version FROM web_revision').first('version');
    const select = db.prepare('SELECT value,quality,state FROM hourly_snowfall WHERE station_id=? AND observed_at=?');
    // Period totals read the hour's copy of its rows, which must follow every revision.
    const copiedRows = async (hour: number) => {
      const { results } = await db
        .prepare('SELECT station_id,value,quality,state FROM hourly_snowfall WHERE observed_at=?')
        .bind(hour)
        .all<{ station_id: string; value: number | null; quality: number | null; state: string }>();
      const readings = await db
        .prepare('SELECT readings FROM hourly_snowfall_ingests WHERE observed_at=?')
        .bind(hour)
        .first<string>('readings');
      assert.deepEqual(
        JSON.parse(readings!),
        Object.fromEntries(results.map((row) => [row.station_id, [row.value, row.quality, row.state]])),
      );
      return results.length;
    };
    let enabled = false;
    let amount = 0;
    let temp = -2;
    const fallback = fetch;
    t.mock.method(globalThis, 'fetch', async (input: string | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.hostname !== 'www.jma.go.jp') return fallback(input, init);
      if (!enabled) return new Response(null, { status: 404 });
      return Response.json({
        '48141': { snow1h: [amount, 0], temp: [temp, 0], wind: [0, 0], windDirection: [0, 0] },
        '11001': { temp: [0, 0], wind: [3.2, 1], windDirection: [0, 6] },
        '20356': { snow1h: [0, 6] },
      });
    });
    const before = Number(await published());
    await assert.rejects(scheduledIngestion(cron, midnight + 54 * 60_000, env), /404/);
    assert.equal(await published(), before);
    assert.equal(
      await db.prepare('SELECT count(*) n FROM observations WHERE observed_at=?').bind(midnight).first('n'),
      3,
    );
    enabled = true;
    const retry = midnight + HOUR + 7 * 60_000;
    await scheduledIngestion(cron, retry, env);
    assert.equal(await published(), before + 2);
    assert.deepEqual(await select.bind('48141', midnight).first(), { value: 0, quality: 0, state: 'observed' });
    assert.deepEqual(await select.bind('20356', midnight).first(), { value: null, quality: 6, state: 'missing' });
    assert.deepEqual(await select.bind('11016', midnight).first(), { value: null, quality: null, state: 'missing' });
    assert.equal(await copiedRows(midnight), stations.size);
    const source = await db
      .prepare('SELECT source_url FROM hourly_snowfall_ingests WHERE observed_at=?')
      .bind(midnight)
      .first('source_url');
    assert.equal(source, 'https://www.jma.go.jp/bosai/amedas/data/map/20261130000000.json');
    await scheduledIngestion(cron, retry, env);
    assert.equal(await published(), before + 2);
    amount = 4;
    await Promise.all([scheduledIngestion(cron, retry, env), scheduledIngestion(cron, retry, env)]);
    assert.equal(await published(), before + 3);
    assert.deepEqual(await select.bind('48141', midnight).first(), { value: 4, quality: 0, state: 'observed' });
    await copiedRows(midnight);

    const weather = (id: string) =>
      db
        .prepare(`SELECT json_extract(readings,'$."' || ?1 || '"') AS cells
      FROM hourly_weather WHERE station_group=substr(?1,1,2) AND observed_at=?2`)
        .bind(id, midnight)
        .first<string>('cells');
    assert.deepEqual(JSON.parse((await weather('11001'))!), [0, 0, 0, 6, 3.2, 1]);
    assert.deepEqual(JSON.parse((await weather('48141'))!), [-2, 0, 0, 0, 0, 0]);
    assert.equal(await weather('20356'), null);
    temp = -3.5;
    await scheduledIngestion(cron, retry, env);
    assert.deepEqual(JSON.parse((await weather('48141'))!), [-3.5, 0, 0, 0, 0, 0]);
    assert.equal(await published(), before + 4);
    await scheduledIngestion(cron, retry, env);
    assert.equal(await published(), before + 4);

    // A new failed backfill stays eligible next hour without blocking the next missed slot.
    enabled = false;
    await assert.rejects(scheduledIngestion(cron, midnight + 27 * 60_000, env), /404/);
    enabled = true;
    await scheduledIngestion(cron, midnight + 47 * 60_000, env);
    assert.deepEqual(await select.bind('48141', midnight - 22 * HOUR).first(), {
      value: 4,
      quality: 0,
      state: 'observed',
    });
    await scheduledIngestion(cron, midnight + 54 * 60_000 + HOUR, env);
    assert.deepEqual(await select.bind('48141', midnight + HOUR).first(), { value: 4, quality: 0, state: 'observed' });
  });

  assert.ok(await db.prepare('SELECT 1 FROM ingest_hours WHERE observed_at<? LIMIT 1').bind(midnight).first());
  assert.equal(
    await db.prepare('SELECT 1 FROM hourly_precipitation WHERE observed_at<? LIMIT 1').bind(midnight).first(),
    null,
  );
  await db.prepare("INSERT INTO stations (id,is_active,snow_id) VALUES ('99999',0,NULL)").run();
  const retiredSnow = await db
    .prepare(`INSERT INTO hourly_snowfall VALUES
    ('99999',?1,1,0,'observed',?1,?1), ('99999',?2,1,0,'observed',?2,?2)`)
    .bind(midnight, midnight + HOUR)
    .run();
  assert.equal(retiredSnow.meta.rows_written, 2);
  await scheduledIngestion('17 18 * * *', midnight + 14 * 24 * HOUR, env);
  assert.equal(
    await db.prepare("SELECT 1 FROM observations WHERE station_id='48141' AND observed_at=?").bind(midnight).first(),
    null,
  );
  assert.equal(await db.prepare('SELECT count(*) n FROM observations').first('n'), 6);
  assert.equal(await db.prepare('SELECT min(observed_at) h FROM hourly_precipitation').first('h'), midnight + HOUR);
  assert.equal(await db.prepare('SELECT min(observed_at) h FROM hourly_snowfall').first('h'), midnight + HOUR);
  assert.deepEqual(
    (await db.prepare("SELECT observed_at FROM hourly_snowfall WHERE station_id='99999'").all()).results,
    [{ observed_at: midnight + HOUR }],
  );
  for (const table of [
    'hourly_weather',
    'hourly_weather_ingests',
    'hourly_weather_extremes',
    'hourly_weather_extreme_ingests',
  ]) {
    assert.equal(await db.prepare('SELECT min(observed_at) h FROM ' + table).first('h'), midnight + HOUR);
  }
  assert.equal(await db.prepare('SELECT min(observed_at) h FROM hourly_snowfall_ingests').first('h'), midnight + HOUR);
  assert.ok(Number(await db.prepare('SELECT count(*) n FROM ingest_failures WHERE expired=1').first('n')) > 0);
  assert.equal(await db.prepare('SELECT count(*) n FROM hourly_final_checks').first('n'), 0);

  await t.test('a May–October snow 404 at :53 is retried before declaring the product suspended', async (t) => {
    const summer = Date.parse('2026-08-01T12:00:00+09:00');
    t.mock.method(Date, 'now', () => summer + 55 * minute);
    let delayed = true;
    const fallback = fetch;
    t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) =>
      delayed && input.includes('/snc00_') ? new Response(null, { status: 404 }) : fallback(input, init),
    );
    await scheduledIngestion(hourlyCron, summer + 53 * minute, env);
    assert.equal(await db.prepare('SELECT 1 FROM ingest_hours WHERE observed_at=?').bind(summer).first(), null);
    delayed = false;
    await scheduledIngestion(hourlyCron, summer + 55 * minute, env);
    assert.equal(
      await db
        .prepare("SELECT snow_depth_status FROM observations WHERE station_id='48141' AND observed_at=?")
        .bind(summer)
        .first('snow_depth_status'),
      'observed',
    );

    await scheduledIngestion(hourlyCron, summer + HOUR + 53 * minute, env);
    requested.length = 0;
    await scheduledIngestion(hourlyCron, summer + HOUR + 55 * minute, env);
    assert.deepEqual(requested, []);
  });
});
