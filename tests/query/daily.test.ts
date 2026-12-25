import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { applyMigrations } from '../support/migrations.mjs';

test('daily history uses completed JST days, retains gaps and cites the original product', async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response() } }',
      d1Databases: ['DB'],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await applyMigrations(db);
  const now = Date.parse('2027-01-01T00:00:00+09:00');
  const data = (at = now) => new SnowData(db, 'https://powder.example', 'en', at);
  const id = '48141';
  const empty = await data().dailyHistory(id);
  assert.ok(empty);
  assert.deepEqual([empty.days, empty.availableFrom, empty.availableTo], [7, null, null]);
  assert.ok(empty.observations.every((row) => row.fetchedAt === null && row.snowDepthMax.sourceUrl === null));
  assert.equal(empty.url, `https://powder.example/en/stations/${id}/daily`);
  assert.equal(await data().dailyHistory('00000'), null);
  for (const invalid of [-1, 0, 1.5, 31]) {
    await assert.rejects(data().dailyHistory(id, invalid), RangeError);
  }

  const insert = db.prepare(`INSERT INTO daily_observations (station_id, day, snow_depth_max,
    snow_depth_max_quality, snow_depth_max_status, snowfall_24h_max, snowfall_24h_max_quality,
    snowfall_24h_max_status, fetched_at, published_at, source_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const day = (offset: number, depth: number | null, quality: number, state: string, file = 'daily') => {
    const start = now + offset * DAY;
    return insert.bind(id, start, depth, quality, state, 0, 8, 'observed', start + DAY, start + DAY + 1, file);
  };
  await db.batch([
    day(-31, 90, 8, 'observed'),
    day(-30, 3, 4, 'observed', 'hourly'),
    day(-2, null, 8, 'no_phenomenon'),
    day(-1, 13, 5, 'observed'),
    day(0, 100, 8, 'observed'),
  ]);
  const result = await data().dailyHistory(id, 30);
  assert.ok(result);
  assert.equal(result.url, `https://powder.example/en/stations/${id}/daily?days=30`);
  assert.equal(result.observations.length, 30);
  assert.deepEqual([result.availableFrom, result.availableTo], ['2026-12-02', '2026-12-31']);
  const oldest = result.observations[0];
  assert.equal(oldest.date, '2026-12-02');
  assert.equal(oldest.snowDepthMax.quality, 4);
  assert.match(oldest.snowDepthMax.sourceUrl!, /mxsnc00_202612030000\.csv$/);
  const [gap, dry, latest] = result.observations.slice(-3);
  assert.deepEqual(
    [gap.date, gap.fetchedAt, gap.publishedAt, gap.snowfall24hMax.sourceUrl],
    ['2026-12-29', null, null, null],
  );
  assert.equal(gap.snowfall24hMax.state, 'missing');
  assert.deepEqual([dry.date, dry.snowDepthMax.state, dry.snowDepthMax.value], ['2026-12-30', 'no_phenomenon', null]);
  assert.deepEqual([latest.date, latest.snowDepthMax.value, latest.snowDepthMax.quality], ['2026-12-31', 13, 5]);
  assert.equal(latest.snowfall24hMax.value, 0);
  assert.match(latest.snowfall24hMax.sourceUrl!, /sndall1231\.csv$/);
  assert.equal(latest.observedAt, jstTimestamp(now));
  assert.equal(latest.publishedAt, jstTimestamp(now + 1));
  const beforeMidnight = await data(now - 1).dailyHistory(id, 1);
  assert.equal(beforeMidnight?.observations[0].date, '2026-12-30');
});
