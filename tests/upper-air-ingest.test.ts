import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';
import { emptyUsage } from '../apps/worker/src/ingest/shared/usage';
import { listCache } from '../apps/worker/src/ingest/upper-air/cache';
import { scheduledUpperAir } from '../apps/worker/src/ingest/upper-air/schedule';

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

test('publishes verified soundings, survives interruptions and never reverts a correction', async (t) => {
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
  for (const name of ['0019_upper_air', '0020_upper_air_ingests']) {
    const sql = await readFile(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8');
    await db.batch(splitSql(sql).map((s) => db.prepare(s)));
  }
  const first = (sql: string) => db.prepare(sql).first();
  const current = () =>
    first('SELECT bulletin,bbb,update_sequence FROM upper_air_current JOIN upper_air_reports USING(report_id)');
  const version = () => first('SELECT version,upper_air_version FROM web_revision');
  const step = (m: number) => scheduledUpperAir(cycle + m * minute, env);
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
  altered[66] ^= 1; // Change the serial number without changing the revision.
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
