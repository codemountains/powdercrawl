import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { historicalWeatherDue } from '@powdercrawl/snow-data/query';
import { database } from './support/database.ts';

test('Grafana coverage counts eligible stations and station history preserves gaps', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const query = (name: string) =>
    db.prepare(readFileSync(new URL('../infra/grafana/queries/' + name + '.sql', import.meta.url), 'utf8'));
  const coverage = query('coverage');
  assert.deepEqual({ ...coverage.get() }, { depth: null, snowfall: null });

  const ids = db
    .prepare('SELECT id FROM stations WHERE is_active=1 AND snow_id IS NOT NULL ORDER BY id LIMIT 4')
    .all()
    .map((row) => String(row.id));
  db.prepare('UPDATE stations SET is_active = (snow_id IS NULL OR id IN (?,?,?,?))').run(...ids);
  const hour = 3_600_000;
  const latest = Math.floor(Date.now() / hour) * hour - hour;
  const add = db.prepare(`INSERT INTO observations
    (station_id, observed_at, snow_depth, snow_depth_quality, snow_depth_status,
     snowfall_24h, snowfall_24h_quality, snowfall_24h_status, extras, fetched_at, published_at)
    VALUES (?,?,?,?,?,?,?,?,'{}',0,0)`);
  add.run(ids[0], latest - 14 * 24 * hour, 1, 8, 'observed', 1, 8, 'observed');
  add.run(ids[0], latest + 2 * hour, 1, 8, 'observed', 1, 8, 'observed');
  assert.deepEqual({ ...coverage.get() }, { depth: null, snowfall: null });
  add.run(ids[0], latest - 2 * hour, 12, 8, 'observed', 3, 8, 'observed');
  add.run(ids[0], latest, 0, 5, 'observed', 3, 4, 'observed');
  add.run(ids[1], latest, null, 8, 'no_phenomenon', null, 0, 'not_observed');
  add.run(ids[2], latest, null, null, 'out_of_season', 0, 8, 'observed');
  // The fourth active station has no row at the latest hour.
  const rates = coverage.get()!;
  assert.ok(Math.abs(Number(rates.depth) - 200 / 3) < 1e-8);
  assert.ok(Math.abs(Number(rates.snowfall) - 100 / 3) < 1e-8);

  const history = query('station-history');
  const from = String(latest - 2 * hour);
  const to = String(latest);
  assert.deepEqual(
    history.all(ids[0], from, to).map((row) => [row.time, row.depth, row.snowfall]),
    [
      [latest - 2 * hour, 12, 3],
      [latest - hour, null, null],
      [latest, 0, null],
    ],
  );
  assert.deepEqual(
    history.all(ids[0], String(latest - hour / 2), to).map((row) => row.time),
    [latest],
  );
});

test('Grafana coverage reads stay bounded as older observation hours accumulate', async (t) => {
  const db = await database(t);
  const coverage = db.prepare(readFileSync(new URL('../infra/grafana/queries/coverage.sql', import.meta.url), 'utf8'));
  const seedHour = db.prepare(`INSERT INTO observations
    (station_id, observed_at, snow_depth_status, snowfall_24h_status, extras, fetched_at, published_at)
    SELECT id, ?, 'missing', 'missing', '{}', 0, 0 FROM stations WHERE is_active = 1`);
  const hour = 3_600_000;
  const latest = Math.floor(Date.now() / hour) * hour - hour;
  await seedHour.bind(latest).run();
  const baseline = await coverage.all();
  await db.batch([1, 2, 3, 4].map((offset) => seedHour.bind(latest - offset * hour)));
  const withHistory = await coverage.all();
  assert.deepEqual(withHistory.results, baseline.results);
  assert.ok(
    withHistory.meta.rows_read < 2 * baseline.meta.rows_read,
    `Adding older hours increased reads from ${baseline.meta.rows_read} to ${withHistory.meta.rows_read}`,
  );
});

test('the obsdl alert requires the exact published JST date after the retry grace period', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE obsdl_days (day INTEGER PRIMARY KEY)');
  const sql = readFileSync(new URL('../infra/grafana/queries/obsdl-freshness.sql', import.meta.url), 'utf8');
  const alert = db.prepare(sql.replace("'now'", '?1'));
  const overdue = (at: string) => alert.get(at)?.overdue;
  const publish = (date: string) =>
    db.prepare('INSERT INTO obsdl_days VALUES (?)').run(Date.parse(date + 'T00:00:00+09:00'));

  assert.equal(overdue('2027-01-01T05:49:59+09:00'), 1);
  publish('2026-12-30');
  assert.equal(overdue('2027-01-01T05:49:59+09:00'), 0);
  publish('2027-01-01');
  assert.equal(overdue('2027-01-01T05:50:00+09:00'), 1);
  publish('2026-12-31');
  assert.equal(overdue('2027-01-01T05:50:00+09:00'), 0);
  assert.equal(overdue('2027-01-02T00:00:00+09:00'), 0);
  // Pages stop showing the reporting day as due when the alert starts.
  assert.equal(historicalWeatherDue(Date.parse('2027-01-01T00:00:00+09:00')), Date.parse('2027-01-01T05:50:00+09:00'));
});
