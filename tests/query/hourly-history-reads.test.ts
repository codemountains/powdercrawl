import assert from 'node:assert/strict';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { database } from '../support/database.ts';

test('hourly history only reads published rows for a sparse station', async (t) => {
  const db = await database(t);
  const id = '48141';
  const end = Date.UTC(2026, 11, 1);
  const data = new SnowData(db, 'https://powder.example', 'ja', end + 5 * 60_000);
  await db.batch([
    db
      .prepare(`INSERT INTO observations
      (station_id,observed_at,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
      VALUES (?,?,'missing','missing','{}',?,?)`)
      .bind(id, end - 12 * HOUR, end, end),
    db.prepare(`INSERT INTO hourly_snowfall VALUES (?,?,0,0,'observed',?,?)`).bind(id, end, end, end),
    db
      .prepare(`INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at)
      VALUES (?,'test','digest',?)`)
      .bind(end, end),
  ]);
  const history = await data.history(id, 336);
  assert.ok(history);
  assert.equal(history.observations.length, 336);
  assert.equal(history.availableFrom, jstTimestamp(end - 12 * HOUR));
  assert.equal(history.availableTo, jstTimestamp(end));
  assert.equal(history.observations.at(-2)?.snowfall1h.sourceUrl, null);
  assert.equal(history.observations.at(-1)?.snowfall1h.value, 0);
  assert.ok(data.rowsRead < 24, `sparse history scanned ${data.rowsRead} rows`);
});
