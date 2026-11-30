// Local release rehearsal using a directory of 24 consecutive hours of JMA files.
// Invoke with npm run test:replay -- <directory> after npm run build.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { SnowData } from "@powdercrawl/snow-data/query";
import { localWorker } from "../support/local-worker.mjs";

const directory = process.argv[2];
if (!directory) throw new Error("Pass the directory containing YYYYMMDDHH00-kind.csv files.");
const hour = 3_600_000;
const day = 24 * hour;
const stamp = time => new Date(time + 9 * hour).toISOString().slice(0, 16).replace(/[-T:]/g, "");
const slots = (await readdir(directory)).flatMap(name => {
  const match = name.match(/^(\d{4})(\d\d)(\d\d)(\d\d)00-snc\.csv$/);
  return match ? [Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4] - 9)] : [];
}).sort((a, b) => a - b).slice(-24);
assert.equal(slots.length, 24);
assert.equal(slots.at(-1) - slots[0], 23 * hour);
const end = slots.at(-1);
const latest = end + 55 * 60_000;
const { runtime, db, scheduled } = await localWorker(async request => {
  const path = new URL(request.url).pathname;
  const [, kind, timestamp] = path.match(/\/(\w+)00_(\d+)\.csv$/) ?? [];
  assert.ok(kind, path);
  return new Response(await readFile(join(directory, timestamp + "-" + kind + ".csv")));
});

async function sourceValues(time, kind, column) {
  const file = await readFile(join(directory, stamp(time) + "-" + kind + ".csv"));
  return new Map(new TextDecoder("shift_jis").decode(file).trimEnd().split(/\r?\n/).slice(1).map(line => {
    const cells = line.split(",");
    const number = value => value === "" ? null : Number(value);
    return [cells[0], [number(cells[column]), number(cells[column + 1])]];
  }));
}

try {
  const skipped = new Set([slots[0], slots[18], slots[21]]);
  for (const time of slots.filter(t => !skipped.has(t))) await scheduled("0,5,10,55 * * * *", time + 55 * 60_000);
  for (const [index, target] of [...skipped].entries()) {
    await scheduled("20,30,40,50 * * * *", end + (20 + 10 * index) * 60_000);
    assert.ok(await db.prepare("SELECT 1 FROM ingest_hours WHERE observed_at=?").bind(target).first());
  }
  const n = await db.prepare("SELECT count(*) AS n FROM stations WHERE active=1").first("n");
  for (const time of slots) {
    const depth = await sourceValues(time, "snc", 9);
    const snow = await sourceValues(time, "sndall", 33);
    const rows = await db.prepare("SELECT * FROM observations WHERE observed_at=?").bind(time).all();
    assert.equal(rows.results.length, n);
    for (const row of rows.results) {
      assert.deepEqual([row.snow_depth, row.snow_depth_quality], depth.get(row.station_id) ?? [null, null]);
      assert.deepEqual([row.snowfall_24h, row.snowfall_24h_quality], snow.get(row.station_id) ?? [null, null]);
    }
  }
  const raw = await runtime.getR2Bucket("RAW");
  const objects = (await raw.list()).objects;
  assert.equal(objects.length, 192);
  for (const { key } of objects) {
    const [, timestamp, filename] = key.split("/");
    const [saved, upstream] = await Promise.all([
      raw.get(key).then(object => object.arrayBuffer()),
      readFile(join(directory, stamp(Number(timestamp)) + "-" + filename)),
    ]);
    assert.ok(Buffer.from(saved).equals(upstream), "Raw bytes differ: " + key);
  }
  await scheduled("0,5,10,55 * * * *", latest);
  assert.equal((await raw.list()).objects.length, 192);

  // Reuse the complete measured day, including ancillary readings, to fill the
  // preceding 14 days of the isolated D1. No synthetic data leaves this runtime.
  const payload = "snow_depth,snow_depth_quality,snowfall_24h,snowfall_24h_quality,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at";
  for (let i = 1; i <= 14; i++) {
    await db.batch([
      db.prepare(`INSERT INTO observations(station_id,observed_at,${payload})
        SELECT station_id,observed_at-?1,${payload} FROM observations WHERE observed_at BETWEEN ?2 AND ?3`)
        .bind(i * day, slots[0], end),
      db.prepare("INSERT INTO ingest_hours SELECT observed_at-?1,manifest,published_at FROM ingest_hours WHERE observed_at BETWEEN ?2 AND ?3")
        .bind(i * day, slots[0], end),
    ]);
  }
  await scheduled("17 18 * * *", latest);
  const size = await db.prepare("SELECT count(*) AS n, min(observed_at) AS oldest FROM observations").all();
  assert.equal(size.results[0].n, n * 336);
  assert.equal(size.results[0].oldest, end - 335 * hour);

  const query = new SnowData(db, "http://localhost", "ja", latest);
  const reads = {};
  async function profile(name, operation) {
    const before = query.rowsRead;
    const result = await operation();
    reads[name] = query.rowsRead - before;
    return result;
  }
  const ranking = await profile("ranking", () => query.rankings({ limit: 100 }));
  assert.ok(ranking.rows.length > 0);
  await profile("search", () => query.search({ query: "長野" }));
  await profile("latest", () => query.latest("48141"));
  const history = await profile("history", () => query.history("48141", 336));
  assert.equal(history.observations.length, 336);
  assert.ok(history.observations.every(item => item.publishedAt));
  const projectedQueryReadsPerDay = 2000 * reads.ranking + 1000 * (reads.search + reads.latest + reads.history);
  console.log(JSON.stringify({
    verifiedHours: 24, restored: [...skipped].map(stamp), stations: n, rawFiles: objects.length,
    rawBytes: objects.reduce((sum, entry) => sum + entry.size, 0), rowsAfterDay15: size.results[0].n,
    d1BytesAfterExpiry: size.meta.size_after, logicalReadsPerUncachedQuery: reads,
    projectedQueryReadsPerDay,
  }, null, 2));
  assert.ok(projectedQueryReadsPerDay <= 4_000_000, "Uncached queries alone exceed the release budget");
} finally {
  await runtime.dispose();
}
