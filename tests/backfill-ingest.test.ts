import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { runBackfill } from '../scripts/backfill/run.mjs';
import { applyMigrations } from './support/migrations.mjs';

const midnight = Date.parse('2026-11-30T00:00:00+09:00');
const fixture = (name: string) => readFile(new URL('./fixtures/jma/' + name, import.meta.url));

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
  // The migrations start scheduled weather collection after this hour.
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
  const { publish } = await import('../apps/worker/src/ingest/upper-air/publish');
  const { emptyUsage } = await import('../apps/worker/src/ingest/shared/usage');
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
  assert.equal(downloads, 1);
});

test('upper-air repair replays processed revisions after losing just the publication pointer', async (t) => {
  const { db, raw, run } = await setup(t, () => assert.fail('unexpected JMA request'));
  const ref = Date.parse('2026-12-17T00:00Z');
  t.mock.method(Date, 'now', () => ref + 5 * HOUR);
  const interim = await fixture('upper-air/IUKC61.bufr');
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
  await db.prepare('DELETE FROM upper_air_current').run();
  assert.equal(await db.prepare("SELECT count(*) n FROM upper_air_ingests WHERE state='processed'").first('n'), 3);
  const restored = await run('upper-air', [ref]);
  assert.equal(restored.totals.completed, 1);
  assert.equal(await selected(), correctedId);

  // A second repair can stop after publishing the interim report. The
  // remaining revisions must still be eligible when the operator retries.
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

test('R2 repair upgrades the published Shionomisaki flight and resolves both quarantined copies of the relaunch', async (t) => {
  const { db, raw, run } = await setup(t, () => assert.fail('unexpected JMA request'));
  const ref = Date.parse('2026-12-16T00:00Z');
  t.mock.method(Date, 'now', () => ref + DAY);
  t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected cache request'));
  const first = await fixture('upper-air/IUSC68-1.bufr');
  const second = await fixture('upper-air/IUSC68-2.bufr');
  const key = (sha: string) => 'raw/wis2/2026121600/IUSC68RJTD/' + sha + '.bufr';
  const prefix =
    'https://wis2globalcache.s3.amazonaws.com/data/jp-jma-gts-to-wis2/data/core/I/U/S/C/68/RJTD/A_IUSC68RJTD160000_C_RJTD_';
  const modified = ref + 3 * HOUR;
  async function save(bytes: Buffer, suffix: string) {
    const sha256 = await sha256Hex(bytes);
    const sourceUrl = prefix + suffix + '.bufr';
    await raw.put(key(sha256), bytes, {
      customMetadata: {
        cache: 'uk_us',
        sourceUrl,
        sha256,
        etag: '"abc"',
        modified: String(modified),
        fetchedAt: String(modified),
        detected: String(modified),
      },
    });
    return { sha256, sourceUrl };
  }
  const original = await save(first, '20261216001331_159');
  assert.equal((await run('upper-air', [ref])).totals.completed, 1);
  // Recreate a pre-migration report and the two ledger entries pointing
  // to one immutable R2 object, which has only one cache's metadata.
  await db
    .prepare(`UPDATE upper_air_reports SET decoder_version=1,serial_number=NULL,
    ascension_number=NULL,release_number=NULL`)
    .run();
  const replacement = await save(second, '20261216022342_222');
  for (const cache of ['jp', 'uk_us']) {
    const url = cache === 'uk_us' ? replacement.sourceUrl : 'https://example.org/other-cache';
    await db
      .prepare(`INSERT INTO upper_air_ingests
      (cache,source_url,etag,size,cache_modified_at,reference_at,wmo_id,bulletin,bbb,detected_at,raw_key,sha256,state,last_error)
      VALUES (?,?,'"abc"',?,?,?,'47778','IUSC68RJTD','',?,?,?,'quarantined','Error: conflicting bulletin contents or revision markers')`)
      .bind(cache, url, second.length, modified, ref, modified, key(replacement.sha256), replacement.sha256)
      .run();
  }
  const selected = () => db.prepare('SELECT report_id FROM upper_air_current').first('report_id');
  assert.equal(await selected(), original.sha256);
  // Do not assume an old report is release 1 when the bytes don't match
  // the digest. A subsequent repair with a verified original must still work.
  const stored = await raw.head(key(original.sha256));
  const damaged = Buffer.from(first);
  damaged[176] ^= 1;
  await raw.put(key(original.sha256), damaged, { customMetadata: stored!.customMetadata });
  const failed = await run('upper-air', [ref]);
  assert.equal(failed.totals.failed, 1);
  assert.match(failed.results[0].detail, /cannot verify original BUFR/);
  assert.equal(await selected(), original.sha256);
  await save(first, '20261216001331_159');
  const result = await run('upper-air', [ref]);
  assert.equal(result.totals.completed, 1, JSON.stringify(result.results));
  assert.equal(await selected(), replacement.sha256);
  assert.deepEqual(
    (
      await db
        .prepare(`SELECT decoder_version,release_number,ascension_number,serial_number
    FROM upper_air_reports ORDER BY release_number`)
        .all()
    ).results,
    [
      { decoder_version: 2, release_number: 1, ascension_number: 850, serial_number: '6201203' },
      { decoder_version: 2, release_number: 2, ascension_number: 851, serial_number: '6200831' },
    ],
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM upper_air_ingests WHERE state='processed' AND last_error IS NULL")
      .first('n'),
    3,
  );
  assert.equal((await run('upper-air', [ref])).totals.skipped, 1);
});
