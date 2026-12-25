import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { runBackfill } from '../../scripts/backfill/run.mjs';
import { applyMigrations } from '../support/migrations.mjs';

const midnight = Date.parse('2026-11-30T00:00:00+09:00');
const fixture = (name: string) => readFile(new URL('../fixtures/jma/' + name, import.meta.url));

async function setup(t: TestContext, respond: (url: URL) => Promise<Response> | Response) {
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {}',
      d1Databases: ['DB'],
      r2Buckets: ['RAW'],
    }),
  );
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('DB');
  const raw = await runtime.getR2Bucket('RAW');
  await applyMigrations(db);
  const original = fetch;
  const requests: URL[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'www.data.jma.go.jp' && url.hostname !== 'www.jma.go.jp') return original(input, init);
    requests.push(url);
    return respond(url);
  });
  async function run(dataset: string, targets: number[]) {
    const results: { stamp: string; status: string; detail: string }[] = [];
    const totals = await runBackfill({ DB: db, RAW: raw }, dataset, targets, (result: (typeof results)[number]) =>
      results.push(result),
    );
    return { totals, results };
  }
  return { db, raw, requests, run };
}

test('manual hourly backfill publishes later targets after a failure and skips a published hour', async (t) => {
  const { db, raw, requests, run } = await setup(t, async (url) => {
    const [, kind, stamp] = /\/(\w+)00_(\d{12})\.csv$/.exec(url.pathname)!;
    if (stamp === '202611292300') return new Response(null, { status: 404 });
    assert.equal(stamp, '202611300000');
    return new Response(await fixture(stamp + '-' + kind + '.csv'));
  });
  const now = midnight + 3 * DAY;
  t.mock.method(Date, 'now', () => now);
  const { totals, results } = await run('hourly', [midnight - HOUR, midnight]);
  assert.deepEqual(totals, { completed: 1, skipped: 0, failed: 1 });
  assert.deepEqual(
    results.map(({ stamp, status }) => [stamp, status]),
    [
      ['2026-11-29T23:00', 'failed'],
      ['2026-11-30T00:00', 'completed'],
    ],
  );
  assert.match(results[0].detail, /404/);
  assert.equal(await db.prepare('SELECT observed_at FROM ingest_hours').first('observed_at'), midnight);
  assert.equal(
    await db
      .prepare('SELECT snow_depth FROM observations WHERE observed_at=? AND station_id=?')
      .bind(midnight, '48141')
      .first('snow_depth'),
    0,
  );
  assert.equal((await raw.list()).objects.length, 8);
  const before = requests.length;
  assert.deepEqual((await run('hourly', [midnight])).totals, { completed: 0, skipped: 1, failed: 0 });
  assert.equal(requests.length, before);
  const expired = await run('hourly', [now - 14 * DAY]);
  assert.equal(expired.results[0].status, 'failed');
  assert.match(expired.results[0].detail, /exceeds the backfill window/);
  assert.equal(requests.length, before);
});

test('manual AMeDAS backfill stores weather before scheduled collection and skips a complete hour', async (t) => {
  let available = false;
  const { db, run, requests } = await setup(t, () =>
    available
      ? Response.json({ '48141': { snow1h: [0, 0], temp: [-1.5, 0], humidity: [93, 0] } })
      : new Response(null, { status: 404 }),
  );
  t.mock.method(Date, 'now', () => midnight + HOUR);
  const failed = await run('amedas', [midnight]);
  assert.equal(failed.results[0].status, 'failed');
  assert.match(failed.results[0].detail, /404/);
  available = true;
  requests.length = 0;
  const result = await run('amedas', [midnight]);
  assert.deepEqual([result.results[0].stamp, result.results[0].status], ['2026-11-30T00:00', 'completed']);
  assert.deepEqual(
    requests.map((url) => url.href),
    ['https://www.jma.go.jp/bosai/amedas/data/map/20261130000000.json'],
  );
  assert.equal(
    await db
      .prepare(`SELECT readings FROM hourly_weather WHERE station_group='48' AND observed_at=?`)
      .bind(midnight)
      .first('readings'),
    '{"48141":[-1.5,0,null,null,null,null,93,0]}',
  );
  assert.equal(
    await db
      .prepare('SELECT state FROM hourly_snowfall WHERE station_id=? AND observed_at=?')
      .bind('48141', midnight)
      .first('state'),
    'observed',
  );
  requests.length = 0;
  assert.equal((await run('amedas', [midnight])).results[0].status, 'skipped');
  assert.equal(requests.length, 0);
});

test('summer daily HTTP 404 is a suspension only within the published availability window', async (t) => {
  const today = Date.parse('2026-08-20T00:00:00+09:00');
  const { db, run } = await setup(t, () => new Response(null, { status: 404 }));
  t.mock.method(Date, 'now', () => today + 12 * HOUR);
  const old = today - 8 * DAY;
  const recent = today - 7 * DAY;
  const unavailable = await run('daily', [old]);
  assert.equal(unavailable.results[0].status, 'failed');
  assert.match(unavailable.results[0].detail, /404/);
  assert.equal(await db.prepare('SELECT 1 FROM daily_ingests WHERE day=?').bind(old).first(), null);
  const suspended = await run('daily', [recent]);
  assert.equal(suspended.results[0].status, 'completed');
  assert.match(suspended.results[0].detail, /季節休止 2件/);
  assert.equal(
    await db
      .prepare('SELECT snow_depth_max_status FROM daily_observations WHERE day=? AND station_id=?')
      .bind(recent, '48141')
      .first('snow_depth_max_status'),
    'out_of_season',
  );
});

test('manual season range preserves the newest total and leaves older days unrequested', async (t) => {
  const { db, raw, requests, run } = await setup(t, async (url) => {
    assert.match(url.pathname, /smsnd_sm1129\.csv$/);
    return new Response(await fixture('20261129-smsnd.csv'));
  });
  t.mock.method(Date, 'now', () => midnight + DAY);
  const { totals, results } = await run('season', [midnight - 2 * DAY, midnight - DAY]);
  assert.deepEqual(totals, { completed: 1, skipped: 1, failed: 0 });
  assert.deepEqual(
    results.map(({ stamp, status }) => [stamp, status]),
    [
      ['2026-11-29', 'completed'],
      ['2026-11-28', 'skipped'],
    ],
  );
  assert.equal(requests.length, 1);
  assert.equal((await raw.list()).objects.length, 1);
  assert.equal(await db.prepare('SELECT end_date FROM season_publication').first('end_date'), '2026-11-29');
});

test('upper-air repair rebuilds the ledger and the selected sounding from R2 without downloading', async (t) => {
  const { db, raw, run } = await setup(t, () => assert.fail('unexpected JMA request'));
  const ref = Date.parse('2026-12-17T00:00Z');
  t.mock.method(Date, 'now', () => ref + 5 * HOUR);
  const { publish } = await import('../../apps/worker/src/ingest/upper-air/publish');
  const { emptyUsage } = await import('../../apps/worker/src/ingest/shared/usage');
  let downloads = 0;
  const bytes = await fixture('upper-air/IUSC61.bufr');
  t.mock.method(globalThis, 'fetch', async () => {
    downloads++;
    return new Response(bytes);
  });
  const sourceUrl =
    'https://wis2globalcache.s3.amazonaws.com/data/jp-jma-gts-to-wis2/data/core/I/U/S/C/61/RJTD/A_IUSC61RJTD170000_C_RJTD_20261217010839_99.bufr';
  const modifiedAt = ref + HOUR;
  await db
    .prepare(`INSERT INTO upper_air_ingests
     (id,cache,source_url,etag,size,cache_modified_at,reference_at,wmo_id,bulletin,bbb,detected_at)
     VALUES (1,'uk_us',?,'"abc"',?,?,?,'47412','IUSC61RJTD','',?)`)
    .bind(sourceUrl, bytes.length, modifiedAt, ref, modifiedAt)
    .run();
  const job = {
    id: 1,
    cache: 'uk_us' as const,
    sourceUrl,
    etag: '"abc"',
    size: bytes.length,
    modifiedAt,
    referenceAt: ref,
    wmoId: '47412',
    bulletin: 'IUSC61RJTD',
    bbb: '',
    rawKey: null,
    sha256: null,
    detectedAt: modifiedAt,
    attempts: 0,
  };
  await publish({ DB: db, RAW: raw }, job, emptyUsage(), true);
  const rows = async () => (await db.prepare('SELECT * FROM upper_air_levels ORDER BY pressure_hpa').all()).results;
  const expected = await rows();
  assert.equal(expected.length, 3);
  assert.equal(expected[2].dew_point_centi_k, 23891);
  const version = () => db.prepare('SELECT decoder_version FROM upper_air_reports').first('decoder_version');
  const revision = () => db.prepare('SELECT upper_air_version FROM web_revision').first('upper_air_version');
  const current = () => db.prepare('SELECT * FROM upper_air_current').first();
  const published = await current();
  assert.equal(await version(), 2);
  await db.batch([
    db.prepare('UPDATE upper_air_reports SET decoder_version=1'),
    db.prepare('UPDATE upper_air_levels SET dew_point_centi_k=NULL'),
  ]);
  const before = await revision();
  const migrated = await run('upper-air', [ref]);
  assert.match(migrated.results[0].detail, /v2移行 1件/);
  assert.equal(await version(), 2);
  assert.deepEqual(await rows(), expected);
  assert.deepEqual(await current(), published);
  const after = await revision();
  assert.notEqual(after, before);
  assert.equal((await run('upper-air', [ref])).totals.skipped, 1);
  assert.equal(await revision(), after);
  for (const name of ['upper_air_current', 'upper_air_reports', 'upper_air_ingests'])
    await db.prepare('DELETE FROM ' + name).run();
  assert.deepEqual(await rows(), []);
  const repaired = await run('upper-air', [ref]);
  assert.equal(repaired.totals.completed, 1, JSON.stringify(repaired.results));
  assert.deepEqual(await rows(), expected);
  assert.equal(await db.prepare('SELECT state FROM upper_air_ingests').first('state'), 'processed');
  assert.equal(await db.prepare('SELECT wmo_id FROM upper_air_current').first('wmo_id'), '47412');
  assert.equal((await run('upper-air', [ref])).totals.skipped, 1);
  assert.equal((await run('upper-air', [ref - 12 * HOUR])).totals.failed, 1);
  await db.batch([
    db.prepare('UPDATE upper_air_reports SET decoder_version=1'),
    db.prepare('UPDATE upper_air_levels SET dew_point_centi_k=NULL'),
  ]);
  const [object] = (await raw.list({ include: ['customMetadata'] })).objects;
  await raw.put(object.key, 'bad bytes', { customMetadata: object.customMetadata });
  assert.match((await run('upper-air', [ref])).results[0].detail, /checksum mismatch/);
  assert.equal(await version(), 1);
  await raw.delete(object.key);
  assert.match((await run('upper-air', [ref])).results[0].detail, /原本欠落 1件/);
  assert.equal(await version(), 1);
  assert.ok((await rows()).every((l) => l.dew_point_centi_k === null));
  assert.equal(downloads, 1);
});

test('upper-air repair replays processed revisions after losing just the publication pointer', async (t) => {
  const { db, raw, run } = await setup(t, () => assert.fail('unexpected JMA request'));
  const ref = Date.parse('2026-12-17T00:00Z');
  t.mock.method(Date, 'now', () => ref + 5 * HOUR);
  const interim = await fixture('upper-air/IUKC61.bufr');
  // Set the interim 850 hPa dew point to BUFR missing (all ones).
  const start = 66 * 8 + 758 + 251 * 168 + 131;
  for (let i = start; i < start + 16; i++) interim[Math.floor(i / 8)] |= 128 >> (i % 8);
  const final = await fixture('upper-air/IUSC61.bufr');
  const correction = Buffer.concat([final.subarray(0, 18), Buffer.from(' CCA'), final.subarray(18)]);
  correction[25 + 16] = 1;
  for (const bytes of [interim, final, correction]) {
    const heading = bytes.toString('ascii', 0, bytes.indexOf(13)).replaceAll(' ', '');
    const bulletin = heading.slice(0, 10);
    const sha256 = await sha256Hex(bytes);
    const sourceUrl =
      'https://wis2globalcache.s3.amazonaws.com/data/jp-jma-gts-to-wis2/data/core/I/U/' +
      heading[2] +
      '/C/61/RJTD/A_' +
      heading +
      '_C_RJTD_20261217010839_99.bufr';
    const timestamp = String(ref + HOUR);
    await raw.put('raw/wis2/2026121700/' + bulletin + '/' + sha256 + '.bufr', bytes, {
      customMetadata: {
        cache: 'uk_us',
        sourceUrl,
        sha256,
        etag: '"abc"',
        modified: timestamp,
        fetchedAt: timestamp,
        detected: timestamp,
      },
    });
  }
  const selected = () => db.prepare('SELECT report_id FROM upper_air_current').first('report_id');
  const correctedId = await sha256Hex(correction);
  assert.equal((await run('upper-air', [ref])).totals.completed, 1);
  assert.equal(await selected(), correctedId);
  await db.batch([
    db.prepare('UPDATE upper_air_reports SET decoder_version=1 WHERE report_id<>?').bind(correctedId),
    db
      .prepare('UPDATE upper_air_levels SET dew_point_centi_k=CASE WHEN report_id=? THEN 27159 ELSE NULL END')
      .bind(correctedId),
  ]);
  const revision = () => db.prepare('SELECT upper_air_version FROM web_revision').first('upper_air_version');
  const before = await revision();
  assert.match((await run('upper-air', [ref])).results[0].detail, /v2移行 2件/);
  assert.equal(await selected(), correctedId);
  assert.equal(await revision(), before);
  const interimId = await sha256Hex(interim);
  assert.deepEqual(
    await db
      .prepare(`SELECT decoder_version,dew_point_centi_k FROM upper_air_reports JOIN upper_air_levels USING(report_id)
    WHERE report_id=? AND pressure_hpa=850`)
      .bind(interimId)
      .first(),
    { decoder_version: 2, dew_point_centi_k: null },
  );
  assert.equal((await run('upper-air', [ref])).totals.skipped, 1);
  assert.equal(
    await db
      .prepare('SELECT min(dew_point_centi_k) AS dew FROM upper_air_levels WHERE report_id=?')
      .bind(correctedId)
      .first('dew'),
    27159,
  );
  await db.prepare('DELETE FROM upper_air_current').run();
  assert.equal(await db.prepare("SELECT count(*) n FROM upper_air_ingests WHERE state='processed'").first('n'), 3);
  const restored = await run('upper-air', [ref]);
  assert.equal(restored.totals.completed, 1);
  assert.equal(await selected(), correctedId);

  await db.prepare('DELETE FROM upper_air_current').run();
  await db
    .prepare(`CREATE TRIGGER stop_finals BEFORE INSERT ON upper_air_current
    WHEN (SELECT bulletin FROM upper_air_reports WHERE report_id=NEW.report_id)='IUSC61RJTD'
    BEGIN SELECT RAISE(ABORT, 'stopped'); END`)
    .run();
  assert.equal((await run('upper-air', [ref])).totals.failed, 1);
  assert.equal(await selected(), await sha256Hex(interim));
  await db.prepare('DROP TRIGGER stop_finals').run();
  assert.equal((await run('upper-air', [ref])).totals.completed, 1);
  assert.equal(await selected(), correctedId);
  assert.equal((await run('upper-air', [ref])).totals.skipped, 1);
});

test('a partial hourly CSV is published, retried from JMA and protected against a late competing repair', async (t) => {
  const now = midnight + HOUR;
  let depth = '///';
  let pause: (() => Promise<void>) | undefined;
  const { db, requests, run, raw } = await setup(t, async (url) => {
    const [, kind] = /\/(\w+)00_202611300000\.csv$/.exec(url.pathname)!;
    const file = await fixture('202611300000-' + kind + '.csv');
    if (kind !== 'snc') return new Response(file);
    const lines = file.toString('latin1').split('\r\n');
    const index = lines.findIndex((line) => line.startsWith('48141,'));
    const cells = lines[index].split(',');
    cells[9] = depth;
    lines[index] = cells.join(',');
    if (pause) {
      const wait = pause;
      pause = undefined;
      await wait();
    }
    return new Response(Buffer.from(lines.join('\r\n'), 'latin1'));
  });
  t.mock.method(Date, 'now', () => now);
  const read = (id: string) =>
    db
      .prepare(
        'SELECT snow_depth, snow_depth_quality, snowfall_24h FROM observations WHERE station_id=? AND observed_at=?',
      )
      .bind(id, midnight)
      .first();
  const retry = () => run('hourly', [midnight]);
  const pending = () =>
    db
      .prepare("SELECT count(*) FROM jma_issues WHERE dataset='hourly' AND partial=1 AND resolved_at IS NULL")
      .first('count(*)');
  assert.equal((await retry()).totals.failed, 1);
  assert.deepEqual(await read('11016'), { snow_depth: 2, snow_depth_quality: 8, snowfall_24h: 3 });
  assert.deepEqual(await read('48141'), { snow_depth: null, snow_depth_quality: 8, snowfall_24h: 1 });
  assert.equal(await pending(), 1);
  assert.match(await (await raw.get('raw/' + midnight + '/snc.csv'))!.text(), /\/\/\//);
  assert.equal((await retry()).totals.failed, 1);
  assert.equal(requests.length, 16);

  const waiting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  pause = () => {
    waiting.resolve();
    return resume.promise;
  };
  depth = 'bad';
  const late = retry();
  await waiting.promise;
  depth = '7';
  try {
    assert.equal((await retry()).totals.completed, 1);
  } finally {
    resume.resolve();
  }
  assert.equal((await late).totals.failed, 0);
  assert.equal(await pending(), 0);
  assert.deepEqual(await read('48141'), { snow_depth: 7, snow_depth_quality: 8, snowfall_24h: 1 });
  assert.equal((await retry()).totals.skipped, 1);
});

test('manual predaily backfill repairs an incomplete precipitation report and skips a complete day', async (t) => {
  const day = Date.parse('2026-12-05T00:00:00+09:00');
  let corrected = false;
  const { db, requests, run } = await setup(t, async (url) => {
    assert.match(url.pathname, /predaily1205\.csv$/);
    const file = await fixture('20261205-predaily.csv');
    return new Response(
      corrected
        ? file
        : Buffer.from(file.toString('latin1').replace(/^(48141,(?:[^,]*,){8})[^,]*/m, '$1invalid'), 'latin1'),
    );
  });
  await db.prepare('UPDATE precipitation_start SET day=?').bind(day).run();
  t.mock.method(Date, 'now', () => day + DAY);
  assert.equal((await run('predaily', [day])).totals.failed, 1);
  corrected = true;
  assert.equal((await run('predaily', [day])).totals.completed, 1);
  assert.equal((await run('predaily', [day])).totals.skipped, 1);
  assert.equal(requests.length, 2);
});

test('nationwide CSV warnings span D1 rows without blocking publication', async (t) => {
  const template = (await fixture('202611300000-preall.csv')).toString('latin1').split('\r\n');
  const cells = template[1].split(',');
  for (let i = 25; i <= 53; i += 4) {
    cells[i] = '-1';
    cells[i + 1] = '9';
  }
  let rain: Buffer;
  const { db, run } = await setup(t, async (url) => {
    const [, kind] = /\/(\w+)00_202611300000\.csv$/.exec(url.pathname)!;
    return new Response(kind === 'preall' ? rain : await fixture('202611300000-' + kind + '.csv'));
  });
  t.mock.method(Date, 'now', () => midnight + HOUR);
  await db.prepare('UPDATE precipitation_start SET first_hour=?').bind(midnight).run();
  const { results } = await db.prepare('SELECT id FROM stations WHERE is_active=1').all<{ id: string }>();
  rain = Buffer.from(
    [template[0], ...results.map(({ id }) => [id, ...cells.slice(1)].join(','))].join('\r\n'),
    'latin1',
  );
  assert.equal((await run('hourly', [midnight])).totals.completed, 1);
  const report = await db
    .prepare(`SELECT count(*) as parts, sum(json_array_length(details)) as warnings,
    max(length(CAST(details AS BLOB))) AS largest FROM jma_issues WHERE dataset='hourly' AND resolved_at IS NULL`)
    .first<{ parts: number; warnings: number; largest: number }>();
  assert.ok(report && report.parts > 1 && report.largest < 2_000_000);
  assert.equal(report.warnings, results.length * 16);
  const row = await db
    .prepare("SELECT snow_depth, extras FROM observations WHERE station_id='11016' AND observed_at=?")
    .bind(midnight)
    .first<{ snow_depth: number; extras: string }>();
  assert.equal(row?.snow_depth, 2);
  assert.deepEqual(JSON.parse(row!.extras).preall.slice(0, 2), [-1, 9]);
});
