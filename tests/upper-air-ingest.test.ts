import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';
import { emptyUsage } from '../apps/worker/src/ingest/shared/usage';
import { createWis2Backfill } from '../apps/worker/src/ingest/upper-air/backfill';
import { listCache } from '../apps/worker/src/ingest/upper-air/cache';
import { scheduledUpperAir } from '../apps/worker/src/ingest/upper-air/schedule';
import { runBackfill } from '../scripts/backfill/run.mjs';

const cycle = Date.parse('2026-12-17T00:00Z');
const minute = 60_000;
const file = async (id: string) => readFile(new URL('./fixtures/jma/upper-air/' + id + '.bufr', import.meta.url));
const early = await file('IUKC61');
const final = await file('IUSC61');
const snapshot = (bytes: Buffer, suffix = 1) => {
  const id = bytes.toString('ascii', 0, bytes.indexOf(13)).replaceAll(' ', '');
  const name = 'A_' + id + '_C_RJTD_20261217003127_' + suffix + '.bufr';
  const path = id[2] + '/C/' + id.slice(4, 6) + '/RJTD/';
  return {
    name,
    bytes,
    key: (jp: boolean) =>
      (jp ? 'wis2/data/wis2/' : 'data/') +
      'jp-jma-gts-to-wis2/data/core/I/U/' +
      path +
      (jp ? id + '/20261217003127_' + suffix + '/1797467487/' : '') +
      name,
  };
};
type Item = ReturnType<typeof snapshot>;
function list(items: Item[], url: URL, next = false) {
  const jp = url.host.startsWith('global-cache-of-japan');
  const matches = items.filter((i) => i.key(jp).startsWith(url.searchParams.get('prefix')!));
  return new Response(`<?xml version="1.0"?><ListBucketResult><KeyCount>${matches.length}</KeyCount>
    <IsTruncated>${next}</IsTruncated>${next ? '<NextContinuationToken>token+/=</NextContinuationToken>' : ''}
    ${matches
      .map(
        (i) => `<Contents><Key>${i.key(jp)}</Key><Size>${i.bytes.length}</Size><ETag>&quot;cafe&quot;</ETag>
    <LastModified>2026-12-17T00:31:49.000Z</LastModified></Contents>`,
      )
      .join('')}</ListBucketResult>`);
}

test('Core listings follow continuation tokens and fail closed on incomplete pages', async (t) => {
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    calls.push(u);
    if (calls.length === 1) return list([], u, true);
    return list([snapshot(early), snapshot(final)], u);
  });
  const objects = await listCache('jp', cycle + 60 * minute, emptyUsage());
  assert.equal(calls.length, 5);
  assert.equal(calls[1].searchParams.get('continuation-token'), 'token+/=');
  assert.equal(calls[2].searchParams.has('continuation-token'), false);
  assert.deepEqual(
    objects.map((item) => item.bulletin),
    ['IUKC61RJTD', 'IUSC61RJTD'],
  );
  assert.equal(objects[0].wmoId, '47412');
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('<ListBucketResult><KeyCount>1</KeyCount></ListBucketResult>'),
  );
  await assert.rejects(listCache('jp', cycle, emptyUsage()), /incomplete/);
});

test('an unsupported file does not suppress other stations on its page', async (t) => {
  const good = snapshot(early);
  const bad = { ...good, key: (jp: boolean) => good.key(jp).replace('.bufr', '.other') };
  t.mock.method(globalThis, 'fetch', async (url: string) => list([bad, good], new URL(url)));
  const warning = t.mock.method(console, 'warn', () => {});
  const objects = await listCache('jp', cycle + 60 * minute, emptyUsage());
  assert.equal(objects.length, 1);
  assert.equal(objects[0].bulletin, 'IUKC61RJTD');
  assert.equal(JSON.parse(warning.mock.calls[0].arguments[0]).rejected, 1);
});

async function setup(t: TestContext) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      d1Databases: ['DB'],
      r2Buckets: ['RAW'],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB'),
    raw = await mf.getR2Bucket('RAW');
  const env = { DB: db, RAW: raw };
  await db.prepare('CREATE TABLE web_revision (id INTEGER PRIMARY KEY,version INTEGER)').run();
  await db.prepare('INSERT INTO web_revision VALUES (1, 1)').run();
  for (const name of [
    '0019_upper_air',
    '0020_upper_air_ingests',
    '0021_upper_air_releases',
    '0022_upper_air_dew_point',
  ]) {
    const sql = await readFile(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8');
    await db.batch(splitSql(sql).map((s) => db.prepare(s)));
  }
  return { db, raw, env, step: (m: number) => scheduledUpperAir(cycle + m * minute, env) };
}

test('between listings an idle tick only checks for eligible work', async (t) => {
  const { db, step } = await setup(t);
  const logs = t.mock.method(console, 'log', () => {});
  const fetches = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected cache request'));
  const idle = async (minuteOfCycle: number) => {
    await step(minuteOfCycle);
    const usage = JSON.parse(logs.mock.calls.at(-1)!.arguments[0]);
    assert.equal(usage.outcome, 'ok');
    assert.equal(usage.d1Statements, 1);
    assert.equal(usage.rowsWritten, 0);
    assert.equal(usage.r2Gets + usage.r2Puts, 0);
    assert.equal(fetches.mock.calls.length, 0);
  };
  await idle(186);
  await db
    .prepare(`INSERT INTO upper_air_ingests
    (cache,source_url,etag,size,cache_modified_at,reference_at,wmo_id,bulletin,bbb,detected_at,state,retry_at)
    VALUES ('jp','unused','"cafe"',1,?,?,'47412','IUKC61RJTD','',?,'failed',?)`)
    .bind(cycle, cycle, cycle, cycle + 196 * minute)
    .run();
  await idle(191);
  await db
    .prepare("INSERT INTO upper_air_cache_state VALUES ('jp',1,?)")
    .bind(cycle + 201 * minute)
    .run();
  await idle(196);
});

test('missing R2 objects do not occupy every slot while the primary cache is cooling down', async (t) => {
  const { db, env, step } = await setup(t);
  const items = [snapshot(early), snapshot(final), snapshot(await file('IUKC65')), snapshot(await file('IUKC69'))];
  let down = false;
  let mirrorGets = 0;
  let primaryGets = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    const jp = u.host.startsWith('global-cache-of-japan');
    if (jp && down) return new Response(null, { status: 429, headers: { 'Retry-After': '1800' } });
    if (u.searchParams.has('prefix')) return list(items, u);
    if (jp) primaryGets++;
    else mirrorGets++;
    return new Response(items.find((i) => url.endsWith('/' + i.name))!.bytes);
  });
  await scheduledUpperAir(cycle + 36 * minute, {
    ...env,
    RAW: {
      put: async () => {
        throw Error('R2 failed');
      },
    } as unknown as R2Bucket,
  });
  assert.equal(primaryGets, 4);
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM upper_air_ingests WHERE state='failed' AND raw_key IS NOT NULL")
      .first('n'),
    4,
  );
  down = true;
  await step(41);
  await step(46);
  assert.equal(mirrorGets, 4);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM upper_air_ingests WHERE cache='uk_us' AND state='processed'").first('n'),
    4,
  );
  const waiting = await db
    .prepare(
      "SELECT count(*) n FROM upper_air_ingests WHERE cache='jp' AND retry_at=? AND raw_key IS NOT NULL AND sha256 IS NOT NULL",
    )
    .bind(cycle + 71 * minute)
    .first('n');
  assert.equal(waiting, 4);
  down = false;
  await step(71);
  assert.equal(primaryGets, 4, 'the primary jobs recover from the mirrored R2 bytes');
  assert.equal(await db.prepare("SELECT count(*) n FROM upper_air_ingests WHERE state='processed'").first('n'), 8);
});

test('only recent failed downloads trigger mirror searches, following their retry schedule', async (t) => {
  const { db, step } = await setup(t);
  let mirrorLists = 0;
  const missing = snapshot(early);
  const unrelated = snapshot(await file('IUKC65'));
  const mirrorGets: string[] = [];
  let available = false;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    const jp = u.host.startsWith('global-cache-of-japan');
    if (jp) return u.searchParams.has('prefix') ? list([missing], u) : new Response(null, { status: 404 });
    if (u.searchParams.has('prefix')) {
      mirrorLists++;
      return list(available ? [missing, unrelated] : [unrelated], u);
    }
    mirrorGets.push(u.pathname.split('/').at(-1)!);
    return new Response(url.endsWith(missing.name) ? missing.bytes : unrelated.bytes);
  });
  await step(36);
  assert.equal(mirrorLists, 0);
  await step(41);
  assert.equal(mirrorLists, 4);
  await step(46);
  assert.equal(mirrorLists, 4, 'no second listing before the ten-minute retry is due');
  assert.deepEqual(mirrorGets, [], 'a targeted search must not enqueue unrelated files');
  available = true;
  await step(51);
  assert.equal(mirrorLists, 8);
  assert.deepEqual(mirrorGets, [missing.name]);
  await step(71);
  assert.equal(mirrorLists, 8, 'the mirror copy has already been processed');
  await step(121);
  assert.deepEqual(
    mirrorGets,
    [missing.name, unrelated.name],
    'regular late-arrival checks still cover other stations',
  );
  assert.equal(await db.prepare('SELECT count(*) n FROM upper_air_current').first('n'), 2);
});

test('a half-hourly listing can rescue a failed file whose retry falls between polls', async (t) => {
  const { db, step } = await setup(t);
  const item = snapshot(early);
  let mirrorGets = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    if (u.searchParams.has('prefix')) return list([item], u);
    if (u.host.startsWith('global-cache-of-japan')) return new Response(null, { status: 404 });
    mirrorGets++;
    return new Response(item.bytes);
  });
  // The primary still lists the file. After these retries its next GET is
  // due at minute 216, between the two listings at minutes 211 and 241.
  for (const minutes of [181, 186, 196]) await step(minutes);
  assert.equal(mirrorGets, 0);
  await step(211);
  assert.equal(mirrorGets, 1);
  assert.equal(await db.prepare('SELECT wmo_id FROM upper_air_current').first('wmo_id'), '47412');
});

test('expired and day-old primary failures cannot keep triggering extra mirror scans', async (t) => {
  const { db, step } = await setup(t);
  let mirrorLists = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    if (!u.host.startsWith('global-cache-of-japan')) mirrorLists++;
    if (u.searchParams.has('prefix')) return list([], u);
    return new Response(null, { status: 404 });
  });
  const due = cycle + (1440 + 41) * minute;
  for (const [index, state] of ['expired', 'failed'].entries()) {
    const item = snapshot(early, index);
    await db
      .prepare(`INSERT INTO upper_air_ingests
    (cache,source_url,etag,size,cache_modified_at,reference_at,wmo_id,bulletin,bbb,detected_at,state,retry_at)
    VALUES ('jp',?,'"cafe"',?,?,?,'47412','IUKC61RJTD','',?,?,?)`)
      .bind(
        'https://global-cache-of-japan.s3.ap-northeast-1.amazonaws.com/' + item.key(true),
        early.length,
        cycle + 32 * minute,
        cycle,
        cycle + 36 * minute,
        state,
        due,
      )
      .run();
  }
  await step(1440 + 41);
  assert.equal(mirrorLists, 0);
});

test('publishes verified soundings, survives interruptions and never reverts a correction', async (t) => {
  const { db, raw, env, step } = await setup(t);
  const first = (sql: string) => db.prepare(sql).first();
  const current = () =>
    first('SELECT bulletin,bbb,update_sequence FROM upper_air_current JOIN upper_air_reports USING(report_id)');
  const version = () => first('SELECT version,upper_air_version FROM web_revision');
  let primaryDown = true;
  let mirrorDown = false;
  let jpCalls = 0;
  let downloads = 0;
  let failPrimaryGet = false;
  let objects = [snapshot(early)];
  const logs = t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (mirrorDown && u.host === 'wis2globalcache.s3.amazonaws.com') return new Response(null, { status: 503 });
    if (u.host.startsWith('global-cache-of-japan')) {
      jpCalls++;
      if (primaryDown) return new Response(null, { status: 429, headers: { 'Retry-After': '900' } });
      if (failPrimaryGet && !u.searchParams.has('prefix')) return new Response(null, { status: 404 });
    }
    if (u.searchParams.has('prefix')) return list(objects, u);
    assert.equal(new Headers(init.headers).get('If-Match'), '"cafe"');
    downloads++;
    const file = objects.find((i) => url.endsWith('/' + i.name));
    return file ? new Response(file.bytes) : new Response(null, { status: 404 });
  });
  await assert.rejects(scheduledUpperAir(cycle, { ...env, RAW_WRITES_ENABLED: 'false' }), /suspended/);
  assert.equal(jpCalls, 0);
  // Simulate an outage after R2 storage, before the D1 publication completes.
  await db
    .prepare("CREATE TRIGGER stop BEFORE INSERT ON upper_air_current BEGIN SELECT RAISE(ABORT,'stopped'); END")
    .run();
  await step(36);
  assert.equal(await current(), null);
  const saved = (await raw.list()).objects[0];
  assert.match(saved.key, /^raw\/wis2\/2026121700\/IUKC61RJTD\/[a-f0-9]{64}\.bufr$/);
  assert.equal((await raw.head(saved.key))!.httpMetadata?.contentType, 'application/octet-stream');
  await db.prepare('DROP TRIGGER stop').run();
  objects = [];
  await step(41);
  assert.equal(jpCalls, 1);
  assert.equal(downloads, 1);
  assert.equal((await current())!.bulletin, 'IUKC61RJTD');
  assert.equal((await first('SELECT count(*) n FROM upper_air_levels'))!.n, 3);
  const before = await version();
  primaryDown = false;
  objects = [snapshot(early)];
  await step(51);
  assert.deepEqual(await version(), before);
  assert.equal((await first('SELECT count(*) n FROM upper_air_reports'))!.n, 1);
  assert.equal(downloads, 1, 'switching back to the primary skips the identical gateway file');
  const afterMirror = downloads;
  await step(56);
  assert.equal(downloads, afterMirror);
  assert.equal(JSON.parse(logs.mock.calls.at(-1)!.arguments[0]).rowsWritten, 0);
  const broken = Buffer.from(early);
  broken[broken.length - 1] = 0;
  objects = [snapshot(final), snapshot(broken, 2)];
  await step(61);
  assert.equal((await current())!.bulletin, 'IUSC61RJTD');
  const snapshots = logs.mock.calls
    .map((c) => JSON.parse(c.arguments[0]))
    .filter((e) => e.operation === 'upper_air.coverage');
  assert.deepEqual(snapshots.at(-1), {
    operation: 'upper_air.coverage',
    referenceAt: cycle,
    receivedStations: 1,
    reportedLevels: 3,
    temperatureLevels: 3,
    backlog: 0,
  });
  assert.equal((await first("SELECT count(*) n FROM upper_air_ingests WHERE state='quarantined'"))!.n, 1);
  const replaced = await version();
  assert.equal(replaced!.version, 1);
  objects = [snapshot(early, 3)];
  await step(66);
  assert.deepEqual(await version(), replaced);
  const altered = Buffer.from(final);
  altered[176] ^= 1; // Change a surface reading without changing the revision.
  objects = [snapshot(altered, 4)];
  await step(71);
  assert.deepEqual(await version(), replaced);
  assert.equal((await first("SELECT count(*) n FROM upper_air_ingests WHERE state='quarantined'"))!.n, 2);
  const correction = Buffer.concat([final.subarray(0, 18), Buffer.from(' CCA'), altered.subarray(18)]);
  correction[25 + 16] = 1;
  objects = [snapshot(correction, 5)];
  await step(76);
  assert.deepEqual(await current(), { bulletin: 'IUSC61RJTD', bbb: 'CCA', update_sequence: 1 });
  const corrected = await version();
  objects = [snapshot(final, 6)];
  await step(81);
  assert.deepEqual(await version(), corrected);
  // Repeating the correction body under a new GTS envelope is idempotent.
  const repeated = Buffer.from(correction);
  repeated.write('RRA', 19);
  objects = [snapshot(repeated, 7)];
  await step(86);
  assert.deepEqual(await version(), corrected);
  assert.equal((await first("SELECT state FROM upper_air_ingests WHERE bbb='RRA'"))!.state, 'processed');
  // Listing succeeded on both sides, but only one cache could deliver the file.
  objects = [snapshot(await file('IUKC69'))];
  failPrimaryGet = true;
  await step(91);
  assert.equal((await first('SELECT count(*) n FROM upper_air_current'))!.n, 1);
  await step(96);
  assert.equal((await first('SELECT count(*) n FROM upper_air_current'))!.n, 2);
  const mirror = await first("SELECT source_url FROM upper_air_reports WHERE wmo_id='47807'");
  assert.match(String(mirror?.source_url), /^https:\/\/wis2globalcache\.s3\.amazonaws\.com\//);
  failPrimaryGet = false;
  // The ledger can already have a raw key if R2 rejected the first PUT.
  objects = [snapshot(await file('IUKC65'))];
  await scheduledUpperAir(cycle + 101 * minute, {
    ...env,
    RAW: {
      put: async () => {
        throw Error('R2 failed');
      },
    } as unknown as R2Bucket,
  });
  assert.equal(await first("SELECT * FROM upper_air_current WHERE wmo_id='47646'"), null);
  primaryDown = true;
  objects = [];
  await step(106);
  const paused = jpCalls;
  await step(111);
  assert.equal(jpCalls, paused);
  primaryDown = false;
  objects = [snapshot(await file('IUKC65')), snapshot(await file('IUKC69'))];
  await step(121);
  assert.equal((await first("SELECT count(*) n FROM upper_air_ingests WHERE state='failed'"))!.n, 0);
  // A full off-peak scan enqueues all objects, but the next five-minute
  // tick drains the remainder without re-listing either cache.
  objects = Array.from({ length: 6 }, (_, i) => snapshot(final, 20 + i));
  await step(181);
  assert.equal(
    logs.mock.calls
      .map((c) => JSON.parse(c.arguments[0]))
      .filter((e) => e.operation === 'upper_air.coverage')
      .at(-1)?.backlog,
    2,
  );
  assert.equal((await first("SELECT count(*) n FROM upper_air_ingests WHERE state='pending'"))!.n, 2);
  const beforeDrain = jpCalls;
  await step(186);
  assert.equal(jpCalls - beforeDrain, 2);
  assert.equal((await first("SELECT count(*) n FROM upper_air_ingests WHERE state='pending'"))!.n, 0);
  objects = [];
  await step(7 * 1440 + 1);
  assert.equal(await current(), null);
  assert.equal((await first('SELECT count(*) n FROM upper_air_levels'))!.n, 0);
  assert.ok((await first('SELECT count(*) n FROM upper_air_ingests'))!.n);
  await step(14 * 1440 + 1);
  assert.equal((await first('SELECT count(*) n FROM upper_air_ingests'))!.n, 0);
  primaryDown = true;
  mirrorDown = true;
  const time = 14 * 1440;
  await assert.rejects(step(time + 6), /No WIS2 cache/);
  assert.equal((await first('SELECT * FROM upper_air_listing_failures'))!.reference_at, cycle + time * minute);
  mirrorDown = false;
  await step(time + 11);
  assert.equal(await first('SELECT * FROM upper_air_listing_failures'), null);
  primaryDown = false;
  mirrorDown = true;
  await step(time + 121);
  assert.equal(await first('SELECT * FROM upper_air_listing_failures'), null);
});

test('WIS2 backfill drains just the selected round, including Cron backlog, and skips copies on rerun', async (t) => {
  const { db, env, raw, step } = await setup(t);
  t.mock.method(Date, 'now', () => cycle + 61 * minute);
  const items = [
    snapshot(early),
    snapshot(final),
    snapshot(await file('IUKC65')),
    snapshot(await file('IUKC69')),
    snapshot(final, 2),
  ];
  const other = { ...items[0], key: (jp: boolean) => items[0].key(jp).replaceAll('RJTD170000', 'RJTD161200') };
  const downloads: string[] = [];
  let cron = true;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    if (u.searchParams.has('prefix')) return list(cron ? items : [...items, other], u);
    downloads.push(url);
    return new Response(items.find((i) => url.endsWith('/' + i.name))!.bytes);
  });
  await step(61);
  assert.equal(downloads.length, 4);
  cron = false;
  const results: { detail: string }[] = [];
  const run = () => runBackfill(env, 'upper-air-wis2', [cycle], (result: { detail: string }) => results.push(result));
  assert.equal((await run()).completed, 1);
  assert.match(results[0].detail, /公開 3地点/);
  assert.equal((await run()).skipped, 1);
  assert.equal(downloads.length, 5);
  assert.equal((await raw.list()).objects.length, 4);
  assert.equal(await db.prepare("SELECT count(*) FROM upper_air_ingests WHERE state='processed'").first('count(*)'), 5);
  assert.equal(
    await db
      .prepare(
        "SELECT bulletin FROM upper_air_current JOIN upper_air_reports USING(report_id) WHERE upper_air_current.wmo_id='47412'",
      )
      .first('bulletin'),
    'IUSC61RJTD',
  );
});

test('WIS2 backfill and a fresh R2 replay both publish the second Shionomisaki completion', async (t) => {
  const { db, env } = await setup(t);
  const ref = Date.parse('2026-12-16T00:00Z');
  t.mock.method(Date, 'now', () => cycle + 61 * minute);
  const items = [
    snapshot(await file('IUSC68-1')),
    snapshot(await file('IUKC68-2')),
    snapshot(await file('IUSC68-2'), 2),
  ];
  const fetches = t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    if (u.searchParams.has('prefix')) return list(items, u);
    return new Response(items.find((i) => url.endsWith('/' + i.name))!.bytes);
  });
  const selected = () =>
    db
      .prepare('SELECT bulletin, release_number FROM upper_air_current JOIN upper_air_reports USING(report_id)')
      .first();
  const expected = { bulletin: 'IUSC68RJTD', release_number: 2 };
  const run = (dataset: string) => runBackfill(env, dataset, [ref], () => {});
  assert.equal((await run('upper-air-wis2')).completed, 1);
  assert.deepEqual(await selected(), expected);

  const requests = fetches.mock.callCount();
  for (const table of ['upper_air_current', 'upper_air_reports', 'upper_air_ingests'])
    await db.prepare('DELETE FROM ' + table).run();
  assert.equal((await run('upper-air')).completed, 1);
  assert.deepEqual(await selected(), expected);
  assert.equal((await run('upper-air')).skipped, 1);
  assert.equal(fetches.mock.callCount(), requests);
});

test('WIS2 backfill uses the mirror after a rate limit and reuses listings across rounds', async (t) => {
  const { env, db } = await setup(t);
  const item = snapshot(final);
  let primary = 0,
    mirror = 0,
    gets = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    if (u.host.startsWith('global-cache-of-japan')) {
      primary++;
      return new Response(null, { status: 429 });
    }
    if (u.searchParams.has('prefix')) {
      mirror++;
      return list([item], u);
    }
    gets++;
    return new Response(item.bytes);
  });
  const backfill = createWis2Backfill(env);
  const now = cycle + 61 * minute;
  t.mock.method(Date, 'now', () => now);
  await assert.rejects(backfill(cycle - 720 * minute, now, emptyUsage()), /No WIS2 BUFR/);
  await backfill(cycle, now, emptyUsage());
  assert.deepEqual([primary, mirror, gets], [1, 4, 1]);
  assert.equal(await db.prepare('SELECT cache FROM upper_air_ingests').first('cache'), 'uk_us');
});

test('WIS2 backfill preserves newer corrections and does not report partial download failures as success', async (t) => {
  const { env, db } = await setup(t);
  const correction = (bbb: string, change: number) => {
    const bytes = Buffer.concat([final.subarray(0, 18), Buffer.from(' ' + bbb), final.subarray(18)]);
    bytes[180] ^= change;
    return snapshot(bytes);
  };
  const items = [snapshot(final), correction('CCB', 0), correction('CCA', 1), snapshot(await file('IUKC65'))];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    if (u.searchParams.has('prefix')) return list(items, u);
    const item = items.find((i) => url.endsWith('/' + i.name))!;
    return item === items.at(-1) ? new Response(null, { status: 404 }) : new Response(item.bytes);
  });
  const now = cycle + 61 * minute;
  t.mock.method(Date, 'now', () => now);
  const usage = emptyUsage();
  await assert.rejects(createWis2Backfill(env)(cycle, now, usage), /1 WIS2 files unresolved/);
  assert.equal(usage.files, 3);
  assert.equal(
    await db.prepare('SELECT bbb FROM upper_air_current JOIN upper_air_reports USING(report_id)').first('bbb'),
    'CCB',
  );
  assert.equal(await db.prepare("SELECT count(*) FROM upper_air_ingests WHERE state='failed'").first('count(*)'), 2);
});

test('WIS2 backfill respects a Cron cooldown and fetches a new completion for an existing station', async (t) => {
  const { db, env, step } = await setup(t);
  let cron = true;
  const gets: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url);
    if (!cron) assert.equal(u.host, 'wis2globalcache.s3.amazonaws.com');
    if (u.searchParams.has('prefix')) return list(cron ? [snapshot(early)] : [snapshot(early), snapshot(final)], u);
    gets.push(url);
    return new Response(cron ? early : final);
  });
  await step(61);
  cron = false;
  await db
    .prepare("INSERT INTO upper_air_cache_state VALUES ('jp',1,?)")
    .bind(cycle + 90 * minute)
    .run();
  await createWis2Backfill(env)(cycle, cycle + 66 * minute, emptyUsage());
  assert.equal(gets.length, 2);
  assert.ok(gets[1].endsWith(snapshot(final).name));
  assert.equal(
    await db
      .prepare('SELECT bulletin FROM upper_air_current JOIN upper_air_reports USING(report_id)')
      .first('bulletin'),
    'IUSC61RJTD',
  );
});

for (const [phase, status] of [
  ['listing', 429],
  ['download', 503],
] as const) {
  test(`Cron honors a WIS2 backfill ${phase} cooldown after HTTP ${status}`, async (t) => {
    const { db, env, step } = await setup(t);
    const items = [snapshot(early), snapshot(final)];
    const now = cycle + 61 * minute;
    t.mock.method(Date, 'now', () => now);
    let primary = 0;
    let mirrorGets = 0;
    let limited = true;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      const u = new URL(url);
      const listing = u.searchParams.has('prefix');
      if (u.host.startsWith('global-cache-of-japan')) {
        primary++;
        if (limited && (phase === 'listing' || !listing))
          return new Response(null, { status, headers: { 'Retry-After': '900' } });
      } else if (!listing) mirrorGets++;
      if (listing) return list(items, u);
      return new Response(items.find((i) => url.endsWith(i.name))!.bytes);
    });
    // The request failed one minute into the run. Retry-After starts at the response.
    await createWis2Backfill(env)(cycle, now - minute, emptyUsage());
    assert.equal(mirrorGets, 2);
    assert.equal(primary, phase === 'listing' ? 1 : 5);
    const before = primary;
    limited = false;
    await step(66);
    await step(71);
    assert.equal(primary, before, 'no primary listing or pending downloads during Retry-After');
    assert.equal(
      await db.prepare("SELECT retry_at FROM upper_air_cache_state WHERE cache='jp'").first('retry_at'),
      now + 15 * minute,
    );
    await step(76);
    assert.ok(primary > before);
    assert.equal(
      await db.prepare("SELECT retry_at FROM upper_air_cache_state WHERE cache='jp'").first('retry_at'),
      null,
    );
  });
}
