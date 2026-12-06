import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { expectedSeasonDate, parseSeason, seasonSourceUrl } from '@powdercrawl/snow-data/jma/season';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { ingestSeason, scheduledSeason } from '../apps/worker/src/ingest/season.ts';
import { type SeasonSnowfallRow, seasonSnowfall, seasonSnowfallSql } from '../packages/snow-data/src/query/season.ts';
import { applyMigrations } from './support/migrations.mjs';

const csv = await readFile(new URL('./fixtures/jma/20261129-smsnd.csv', import.meta.url));
const ids = new Set(['11016', '18273', '20356', '31001', '48141']);
const day = '2026-11-29';
const time = Date.parse('2026-11-30T05:15:00+09:00');

test('the official season total preserves the period, quality, no phenomenon and observed zero', () => {
  assert.equal(expectedSeasonDate(time - 1), '2026-11-28');
  assert.equal(expectedSeasonDate(time), day);
  assert.equal(expectedSeasonDate(Date.parse('2027-01-01T05:15:00+09:00')), '2026-12-31');
  assert.match(seasonSourceUrl('2027-01-02'), /smsnd_sm0102\.csv$/);
  const bytes = Uint8Array.from(csv).buffer;
  const rows = parseSeason(bytes, day, ids);
  assert.deepEqual(
    rows.map((r) => [r.stationId, r.value, r.quality, r.state]),
    [
      ['11016', 45, 8, 'observed'],
      ['18273', null, 8, 'no_phenomenon'],
      ['20356', 0, 4, 'observed'],
      ['31001', 0, 5, 'observed'],
      ['48141', 68, 8, 'observed'],
    ],
  );
  assert.ok(rows.every((row) => row.startDate === '2026-11-01'));
  assert.throws(() => parseSeason(bytes, '2027-11-29', ids), /wrong observation date/);
  const altered = (before: string, after: string) =>
    Uint8Array.from(Buffer.from(csv.toString('latin1').replace(before, after), 'latin1')).buffer;
  assert.throws(() => parseSeason(altered(',68,8,2026,11,1', ',68,8,2026,11,31'), day, ids), /invalid CSV date/);
  assert.throws(() => parseSeason(altered(',68,8,', ',-1,8,'), day, ids), /invalid value/);
  assert.equal(parseSeason(altered(',68,8,', ',,1,'), day, ids).at(-1)?.state, 'missing');
  assert.equal(parseSeason(altered(',68,8,', ',,0,'), day, ids).at(-1)?.state, 'not_observed');
});

test('daily season collection retries, restores raw, corrects and replaces the nationwide publication atomically', async (t) => {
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
  const env = { DB: db, RAW: await mf.getR2Bucket('RAW') };
  await applyMigrations(db);
  let status = 503;
  let data = csv;
  let requests = 0;
  let pauseNext: (() => Promise<void>) | undefined;
  const original = fetch;
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.host !== 'www.data.jma.go.jp') return original(input, init);
    requests++;
    const response = new Response(status === 200 ? data : null, { status });
    if (pauseNext) {
      const pause = pauseNext;
      pauseNext = undefined;
      await pause();
    }
    return response;
  });
  const latest = async (id: string, now = time) => {
    const row = await db.prepare(seasonSnowfallSql).bind(id).first<SeasonSnowfallRow>();
    return seasonSnowfall(row ?? undefined, now);
  };
  const version = () => db.prepare('SELECT version FROM web_revision').first<number>('version');
  const initial = await version();
  await assert.rejects(scheduledSeason(time, env), /HTTP 503/);
  assert.equal(await latest('48141'), null);
  status = 200;
  await db
    .prepare(
      "CREATE TRIGGER season_interrupted BEFORE INSERT ON season_publication BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
    )
    .run();
  await assert.rejects(scheduledSeason(time + 600_000, env), /interrupted/);
  assert.deepEqual(
    (await env.RAW.list()).objects.map((object) => object.key),
    ['raw/season/2026-11-29/smsnd.csv'],
  );
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM season_readings').first('n'), 0);
  await db.prepare('DROP TRIGGER season_interrupted').run();
  await scheduledSeason(time + 1_200_000, env);
  assert.equal(requests, 2);
  assert.equal(await version(), initial! + 1);
  const hakuba = await latest('48141');
  assert.equal(hakuba?.value, 68);
  assert.equal(hakuba?.endDate, day);
  assert.equal(hakuba?.sourceUrl, seasonSourceUrl(day));
  assert.deepEqual(await latest('48141', time + 2 * 86_400_000), hakuba);
  assert.equal(await latest('48141', Date.parse('2027-11-02T05:15:00+09:00')), null);
  await scheduledSeason(time + 1_800_000, env);
  assert.equal(requests, 2);
  assert.equal((await ingestSeason(env, day, { refresh: true })).r2Puts, 0);
  assert.deepEqual(await latest('48141'), hakuba);
  assert.equal(await version(), initial! + 1);
  const beforeReplay = requests;
  await scheduledSeason(time, env);
  assert.equal(requests, beforeReplay);
  const hour = 3_600_000;
  const afternoon = time + 8 * hour;
  status = 503;
  await assert.rejects(scheduledSeason(afternoon, env), /HTTP 503/);
  status = 200;
  data = Buffer.from(csv.toString('latin1').replace(',68,8,', ',70,5,'), 'latin1');
  await db
    .prepare("CREATE TRIGGER season_retry BEFORE INSERT ON season_publication BEGIN SELECT RAISE(ABORT, 'retry'); END")
    .run();
  await assert.rejects(scheduledSeason(afternoon + 600_000, env), /retry/);
  await db.prepare('DROP TRIGGER season_retry').run();
  const afterRaw = requests;
  await scheduledSeason(afternoon + 1_200_000, env);
  assert.equal(requests, afterRaw);
  assert.equal((await env.RAW.list()).objects.length, 2);
  assert.equal((await latest('48141'))?.value, 70);
  assert.equal((await latest('48141'))?.quality, 5);
  // The 01 JST file matches the 13 JST publication, but 19 JST finishes while it is in flight.
  const waiting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  pauseNext = () => {
    waiting.resolve();
    return resume.promise;
  };
  const overnight = scheduledSeason(time + 20 * hour, env);
  await waiting.promise;
  data = csv;
  await scheduledSeason(time + 14 * hour, env);
  assert.equal((await latest('48141'))?.value, 68);
  resume.resolve();
  await overnight;
  assert.equal((await latest('48141'))?.value, 70);
  const afterOvernight = requests;
  await scheduledSeason(time + 14 * hour + 600_000, env);
  await scheduledSeason(time + 20 * hour + 600_000, env);
  assert.equal(requests, afterOvernight);
  await assert.rejects(ingestSeason(env, '2026-11-30'), /wrong observation date/);
  assert.equal((await latest('48141'))?.value, 70);
  data = Buffer.from(
    csv
      .toString('latin1')
      .replaceAll('2026,11,29,,,', '2026,11,30,,,')
      .split('\r\n')
      .filter((line) => !line.startsWith('48141,'))
      .join('\r\n'),
    'latin1',
  );
  await ingestSeason(env, '2026-11-30');
  const nextDay = time + 86_400_000;
  assert.equal((await latest('48141', nextDay))?.state, 'missing');
  assert.equal((await latest('11016', nextDay))?.value, 45);
  const beforeCheck = requests;
  const beforeVersion = await version();
  await scheduledSeason(nextDay, env);
  await scheduledSeason(nextDay + 600_000, env);
  assert.equal(requests, beforeCheck + 1);
  assert.equal(await version(), beforeVersion);
  assert.equal((await ingestSeason(env, day, { refresh: true })).fetches, 0);
  const before = requests;
  await assert.rejects(
    scheduledSeason(nextDay + 86_400_000, { ...env, RAW_WRITES_ENABLED: 'false' }),
    /R2 operations suspended/,
  );
  assert.equal(requests, before);
  assert.ok(
    await db
      .prepare("SELECT 1 FROM ingest_events WHERE outcome='season_failed' AND detail LIKE 'R2 operations suspended%'")
      .first(),
  );
  status = 404;
  await ingestSeason(env, '2027-06-01');
  const summer = await latest('48141', Date.parse('2027-06-02T05:16:00+09:00'));
  assert.deepEqual([summer?.value, summer?.state, summer?.sourceUrl], [null, 'out_of_season', null]);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM season_readings').first('n'), 0);
});
