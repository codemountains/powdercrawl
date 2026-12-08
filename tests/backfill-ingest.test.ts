import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { obsdlReportingDate } from '../scripts/backfill/obsdl-reporting-date.mjs';
import { planRange } from '../scripts/backfill/range.ts';
import { runBackfill } from '../scripts/backfill/run.mjs';
import { applyMigrations } from './support/migrations.mjs';

const midnight = Date.parse('2026-11-30T00:00:00+09:00');
const heartbeatUrl = 'https://heartbeat.invalid/obsdl-token';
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
  const heartbeats: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname === 'heartbeat.invalid') {
      heartbeats.push(url.href);
      return new Response(null, { status: 204 });
    }
    if (url.hostname !== 'www.data.jma.go.jp' && url.hostname !== 'www.jma.go.jp') return original(input, init);
    requests.push(url);
    return respond(url);
  });
  async function run(dataset: string, targets: number[], obsdlHeartbeatUrl?: string) {
    const results: { stamp: string; status: string; detail: string }[] = [];
    const totals = await runBackfill(
      { DB: db, RAW: raw },
      dataset,
      targets,
      (result: (typeof results)[number]) => results.push(result),
      obsdlHeartbeatUrl,
    );
    return { totals, results };
  }
  return { db, raw, requests, heartbeats, run };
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

test('manual hourly backfill recovers an absent AMeDAS weather publication independently of stored CSVs', async (t) => {
  let available = false;
  const { db, run, requests } = await setup(t, async (url) => {
    if (url.hostname === 'www.jma.go.jp') {
      return available
        ? Response.json({ '48141': { snow1h: [0, 0], temp: [-1.5, 0] } })
        : new Response(null, { status: 404 });
    }
    const [, kind] = /\/(\w+)00_\d{12}\.csv$/.exec(url.pathname)!;
    return new Response(await fixture('202611300000-' + kind + '.csv'));
  });
  t.mock.method(Date, 'now', () => midnight + HOUR);
  await db.prepare('UPDATE weather_start SET first_hour=?').bind(midnight).run();
  assert.equal((await run('hourly', [midnight])).results[0].status, 'failed');
  assert.equal(await db.prepare('SELECT observed_at FROM ingest_hours').first('observed_at'), midnight);
  available = true;
  requests.length = 0;
  const result = await run('hourly', [midnight]);
  assert.equal(result.results[0].status, 'completed');
  assert.match(result.results[0].detail, /アメダス1件/);
  assert.deepEqual(
    requests.map((url) => url.hostname),
    ['www.jma.go.jp'],
  );
  assert.equal(
    await db
      .prepare(`SELECT json_extract(readings,'$."48141"[0]') AS temp
    FROM hourly_weather WHERE station_group='48' AND observed_at=?`)
      .bind(midnight)
      .first('temp'),
    -1.5,
  );
  requests.length = 0;
  assert.equal((await run('hourly', [midnight])).results[0].status, 'skipped');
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

test('manual obsdl backfill skips a stored day and reports an unavailable day as failed', async (t) => {
  const { db, requests, run } = await setup(t, () => new Response(null, { status: 503 }));
  const today = midnight + DAY;
  t.mock.method(Date, 'now', () => today);
  await db
    .prepare('INSERT INTO obsdl_days(day,raw_key,sha256,fetched_at,published_at) VALUES(?,?,?,?,?)')
    .bind(midnight - DAY, 'raw/obsdl/stored.csv', '0'.repeat(64), today, today)
    .run();

  const { totals, results } = await run('obsdl', [midnight - DAY, midnight]);
  assert.deepEqual(totals, { completed: 0, skipped: 1, failed: 1 });
  assert.deepEqual(
    results.map(({ stamp, status }) => [stamp, status]),
    [
      ['2026-11-29', 'skipped'],
      ['2026-11-30', 'failed'],
    ],
  );
  assert.deepEqual(
    requests.map((url) => url.href),
    ['https://www.data.jma.go.jp/risk/obsdl/show/table'],
  );
  assert.match(results[1].detail, /503/);
});

test('scheduled obsdl retry publishes the previous JST date once and accepts genuine gaps', async (t) => {
  let ready = false;
  const { db, requests, heartbeats, run } = await setup(t, async () =>
    ready ? new Response(await fixture('20261207-obsdl.csv')) : new Response(null, { status: 503 }),
  );
  await db.prepare("UPDATE stations SET is_active=0 WHERE id NOT IN ('14163','48141')").run();
  t.mock.method(Date, 'now', () => Date.parse('2026-12-08T05:30:00+09:00'));
  async function scheduled(cron: string, createdAt: string) {
    const day = obsdlReportingDate(cron, createdAt);
    return (await run('obsdl', planRange('obsdl', day, day), heartbeatUrl)).results[0];
  }
  const workflow = await readFile(new URL('../.github/workflows/collect-obsdl.yml', import.meta.url), 'utf8');
  const schedules = [...workflow.matchAll(/^\s*- cron: ["']([^"']+)["']/gm)].map((match) => match[1]);
  assert.deepEqual(schedules, ['20 18 * * *', '20 20 * * *']);
  const [initialCron, retryCron] = schedules;
  const initial = await scheduled(initialCron, '2026-12-07T18:20:00Z');
  assert.equal(initial.stamp, '2026-12-07');
  assert.equal(initial.status, 'failed');
  assert.deepEqual(heartbeats, []);
  ready = true;
  const retry = await scheduled(retryCron, '2026-12-07T20:20:00Z');
  assert.deepEqual([retry.stamp, retry.status], [initial.stamp, 'completed']);
  assert.deepEqual(heartbeats, [heartbeatUrl]);
  const row = await db
    .prepare(`SELECT readings->>'$[23].weather.quality' AS quality FROM obsdl_station_days WHERE station_id='48141'`)
    .first();
  assert.deepEqual(row, { quality: 0 });
  const repeated = await scheduled(retryCron, '2026-12-07T20:20:00Z');
  assert.equal(repeated.status, 'skipped');
  assert.equal(requests.length, 2);
  assert.deepEqual(heartbeats, [heartbeatUrl]);
});

for (const { name, now, url } of [
  { name: 'a manual backfill', now: '2026-12-08T05:30:00+09:00', url: undefined },
  { name: 'a delayed scheduled run', now: '2026-12-09T08:00:00+09:00', url: heartbeatUrl },
]) {
  test(`obsdl publication by ${name} sends no heartbeat`, async (t) => {
    const { db, heartbeats, run } = await setup(t, async () => new Response(await fixture('20261207-obsdl.csv')));
    await db.prepare("UPDATE stations SET is_active=0 WHERE id NOT IN ('14163','48141')").run();
    t.mock.method(Date, 'now', () => Date.parse(now));
    // A runner starting after the next JST midnight still uses the original schedule's reporting date.
    const day = url ? obsdlReportingDate('20 20 * * *', '2026-12-08T15:01:00Z') : '2026-12-07';
    const { results } = await run('obsdl', planRange('obsdl', day, day), url);
    assert.deepEqual([results[0].stamp, results[0].status], ['2026-12-07', 'completed']);
    assert.deepEqual(heartbeats, []);
  });
}
