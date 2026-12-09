import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { runScheduled } from '../apps/worker/src/ingest/index.ts';
import { ingestObsdlDay } from '../apps/worker/src/ingest/obsdl.ts';
import { emptyUsage } from '../apps/worker/src/ingest/shared/usage.ts';
import { applyMigrations } from './support/migrations.mjs';

async function setup(t: TestContext) {
  const runtime = new Miniflare(
    convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases: ['DB'], r2Buckets: ['RAW'] }),
  );
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('DB');
  const raw = await runtime.getR2Bucket('RAW');
  const csv = await readFile(new URL('./fixtures/jma/20261207-obsdl.csv', import.meta.url));
  await applyMigrations(db);
  await db.prepare("UPDATE stations SET is_active=0 WHERE id NOT IN ('14163','48141')").run();
  return { db, raw, csv };
}

test('obsdl publishes a complete day once and resumes a failed D1 publication from validated raw bytes', async (t) => {
  const { db, raw, csv } = await setup(t);
  const env = { DB: db, RAW: raw };
  const day = Date.parse('2026-12-07T00:00:00+09:00');
  const revision = () => db.prepare('SELECT version FROM web_revision WHERE id=1').first<number>('version');
  const before = (await revision())!;
  const fetchLive = globalThis.fetch;
  let response = new Response(null, { status: 503 });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init?: RequestInit) => {
    if (!(input instanceof Request) || new URL(input.url).hostname !== 'www.data.jma.go.jp') {
      return fetchLive(input, init);
    }
    requests++;
    assert.equal(input.method, 'POST');
    assert.deepEqual(JSON.parse(new URLSearchParams(await input.text()).get('stationNumList')!), ['s47412', 'a0396']);
    return response;
  });

  await assert.rejects(ingestObsdlDay({ ...env, RAW_WRITES_ENABLED: 'false' }, day), /R2 operations suspended/);
  assert.equal(requests, 0);
  await assert.rejects(ingestObsdlDay(env, day), /JMA HTTP 503/);
  response = new Response('<html>still preparing</html>');
  await assert.rejects(ingestObsdlDay(env, day));
  assert.equal((await raw.list()).objects.length, 0);

  await db
    .prepare(`CREATE TRIGGER abort_publication BEFORE INSERT ON obsdl_station_days
    BEGIN SELECT RAISE(ABORT,'failed publication'); END`)
    .run();
  response = new Response(csv);
  await assert.rejects(ingestObsdlDay(env, day), /failed publication/);
  assert.equal(await revision(), before);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM obsdl_days').first('n'), 0);
  const objects = (await raw.list()).objects;
  assert.equal(objects.length, 1);
  assert.deepEqual(Buffer.from(await (await raw.get(objects[0].key))!.arrayBuffer()), csv);
  await db.prepare('DROP TRIGGER abort_publication').run();

  const retry = emptyUsage();
  await ingestObsdlDay(env, day, retry);
  assert.equal(await revision(), before + 1);
  assert.equal(retry.files, 1);
  assert.equal(retry.fetches, 0);
  assert.equal(requests, 3);
  const published = await db
    .prepare('SELECT raw_key,sha256,fetched_at,published_at FROM obsdl_days WHERE day=?')
    .bind(day)
    .first<{ raw_key: string; sha256: string; fetched_at: number; published_at: number }>();
  assert.equal(published?.raw_key, objects[0].key);
  assert.match(published!.sha256, /^[a-f0-9]{64}$/);
  assert.ok(published!.published_at >= published!.fetched_at);
  const station = await db
    .prepare(`SELECT json_array_length(readings) AS hours,
    readings->>'$[23].weather.quality' AS weather_quality,
    readings->>'$[23].relativeHumidity.value' AS humidity,
    readings->>'$[11].sunshineDuration.value' AS noon_sun,
    readings->>'$[23].sunshineDuration.value' AS midnight_sun,
    readings->>'$[23].sunshineDuration.quality' AS midnight_sun_quality
    FROM obsdl_station_days WHERE station_id='48141' AND day=?`)
    .bind(day)
    .first();
  assert.deepEqual(station, {
    hours: 24,
    weather_quality: 0,
    humidity: 94,
    noon_sun: 0,
    midnight_sun: null,
    midnight_sun_quality: 8,
  });
  const skipped = emptyUsage();
  await ingestObsdlDay(env, day, skipped);
  assert.equal(await revision(), before + 1);
  assert.equal(skipped.r2Gets, 0);
  assert.equal(requests, 3);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM obsdl_station_days').first('n'), 2);
  await db.prepare('DELETE FROM obsdl_days WHERE day=?').bind(day).run();
  assert.equal(await revision(), before + 2);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM obsdl_station_days').first('n'), 0);
});

for (const [environment, minute] of [
  ['staging', '03'],
  ['production', '13'],
]) {
  test(`the ${environment} historical CSV Cron retries its scheduled JST day and pings only on fresh publication`, async (t) => {
    const { db, raw, csv } = await setup(t);
    const heartbeat = 'https://heartbeat.invalid/obsdl';
    const env = { DB: db, RAW: raw, OBSDL_HEARTBEAT_URL: heartbeat };
    const cron = `${Number(minute)} 18,20 * * *`;
    const first = Date.parse(`2026-12-08T03:${minute}:00+09:00`);
    const retry = Date.parse(`2026-12-08T05:${minute}:00+09:00`);
    let now = retry;
    t.mock.method(Date, 'now', () => now);
    const fetchLive = globalThis.fetch;
    let downloads = 0;
    let pings = 0;
    t.mock.method(globalThis, 'fetch', async (input: string | Request, init?: RequestInit) => {
      if (input === heartbeat) {
        pings++;
        return new Response(null, { status: 204 });
      }
      if (input instanceof Request && new URL(input.url).hostname === 'www.data.jma.go.jp') {
        downloads++;
        return downloads === 1 ? new Response(null, { status: 503 }) : new Response(csv);
      }
      return fetchLive(input, init);
    });
    await assert.rejects(runScheduled(cron, first, env), /JMA HTTP 503/);
    assert.equal(pings, 0);
    await runScheduled(cron, retry, env);
    const day = Date.parse('2026-12-07T00:00:00+09:00');
    assert.equal(await db.prepare('SELECT day FROM obsdl_days').first('day'), day);
    assert.equal(pings, 1);
    await runScheduled(cron, retry, env);
    assert.equal(downloads, 2);
    assert.equal(pings, 1);

    // An event delivered after another JST midnight must still fill its original day.
    await db.prepare('DELETE FROM obsdl_days').run();
    now = Date.parse('2026-12-09T08:00:00+09:00');
    await runScheduled(cron, first, env);
    assert.equal(await db.prepare('SELECT day FROM obsdl_days').first('day'), day);
    assert.equal(downloads, 2);
    assert.equal(pings, 1);
  });
}
