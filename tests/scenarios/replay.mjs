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
const files = new Set(await readdir(directory));
const slots = [...files].flatMap(name => {
  const match = name.match(/^(\d{4})(\d\d)(\d\d)(\d\d)00-snc\.csv$/);
  return match ? [Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4] - 9)] : [];
}).sort((a, b) => a - b).slice(-24);
assert.equal(slots.length, 24);
assert.equal(slots.at(-1) - slots[0], 23 * hour);
const end = slots.at(-1);
const latest = end + 55 * 60_000;
const amedasHours = slots.filter(time => files.has(stamp(time) + "-amedas.json")).length;
assert.ok(amedasHours === 0 || amedasHours === 24, "Supply AMeDAS maps for all 24 replay hours");
const combinedCron = "7,20,27,30,40,47,50,54 * * * *";
const hourlyCron = "0,5,10,53,55 * * * *";
const { runtime, db, scheduled } = await localWorker(async request => {
  const path = new URL(request.url).pathname;
  const map = path.match(/^\/bosai\/amedas\/data\/map\/(\d{12})00\.json$/);
  if (map) return new Response(await readFile(join(directory, map[1] + "-amedas.json")));
  const [, kind, timestamp] = path.match(/\/(\w+)00_(\d+)\.csv$/) ?? [];
  assert.ok(kind, path);
  return new Response(await readFile(join(directory, timestamp + "-" + kind + ".csv")));
});

async function verifySnowfall(time, stationCount) {
  const upstream = JSON.parse(await readFile(join(directory, stamp(time) + "-amedas.json"), "utf8"));
  const { results } = await db.prepare("SELECT station_id,value,quality,state FROM hourly_snowfall WHERE observed_at=?").bind(time).all();
  assert.equal(results.length, stationCount);
  for (const row of results) {
    const tuple = upstream[row.station_id]?.snow1h;
    const quality = tuple?.[1] ?? null;
    const value = [0, 1, 4].includes(quality) ? tuple[0] : null;
    const inapplicable = tuple && (quality === null || quality === 7);
    const state = value !== null ? "observed" : inapplicable ? "not_observed" : "missing";
    assert.deepEqual([row.value, row.quality, row.state], [value, quality, state], stamp(time) + " " + row.station_id);
  }
}

async function sourceValues(time, kind, ...columns) {
  const file = await readFile(join(directory, stamp(time) + "-" + kind + ".csv"));
  return new Map(new TextDecoder("shift_jis").decode(file).trimEnd().split(/\r?\n/).slice(1).map(line => {
    const cells = line.split(",");
    const number = value => value === "" ? null : Number(value);
    return [cells[0], columns.flatMap(column => [number(cells[column]), number(cells[column + 1])])];
  }));
}

try {
  await db.prepare("UPDATE precipitation_start SET first_hour=? WHERE id=1").bind(slots[0]).run();
  const skipped = new Set([slots[0], slots[18], slots[21]]);
  for (const time of slots.filter(t => !skipped.has(t))) {
    await scheduled(hourlyCron, time + 53 * 60_000);
    if (amedasHours) await scheduled(combinedCron, time + 54 * 60_000);
  }
  const recoveryMinutes = [27, 47, 87];
  for (const [index, target] of [...skipped].entries()) {
    await scheduled(combinedCron, end + (20 + 10 * index) * 60_000);
    assert.ok(await db.prepare("SELECT 1 FROM ingest_hours WHERE observed_at=?").bind(target).first());
    assert.ok(await db.prepare("SELECT 1 FROM hourly_precipitation WHERE observed_at=? LIMIT 1").bind(target).first());
    if (amedasHours) {
      await scheduled(combinedCron, end + recoveryMinutes[index] * 60_000);
      assert.ok(await db.prepare("SELECT digest FROM hourly_snowfall_ingests WHERE observed_at=?").bind(target).first("digest"));
    }
  }
  const { results: stations } = await db.prepare("SELECT id,snow_id,elements FROM stations WHERE is_active=1").all();
  const snowStations = stations.filter(s => s.snow_id !== null);
  const rainStations = stations.filter(s => JSON.parse(s.elements).includes("precipitation"));
  const rainOnly = rainStations.filter(s => s.snow_id === null);
  const rainGroups = new Set(rainOnly.map(s => s.id.slice(0, 2)));
  const rainOnlyId = "13011"; // Horonobe has a rain gauge and no snow sensor.
  assert.ok(rainOnly.some(station => station.id === rainOnlyId));
  const referenceRain = new Map();
  let verifiedPrecipitationReadings = 0;
  for (const time of slots) {
    const depth = await sourceValues(time, "snc", 9);
    const snow = await sourceValues(time, "sndall", 33);
    const rows = await db.prepare("SELECT * FROM observations WHERE observed_at=?").bind(time).all();
    assert.equal(rows.results.length, snowStations.length);
    const rain = await sourceValues(time, "preall", 25, 29, 33, 37, 41, 45, 49, 53);
    referenceRain.set(time % day, rain);
    const storedRain = new Map();
    for (const row of rows.results) {
      assert.deepEqual([row.snow_depth, row.snow_depth_quality], depth.get(row.station_id) ?? [null, null]);
      assert.deepEqual([row.snowfall_24h, row.snowfall_24h_quality], snow.get(row.station_id) ?? [null, null]);
      const cells = JSON.parse(row.extras).preall;
      if (cells) storedRain.set(row.station_id, cells);
    }
    const { results: groups } = await db.prepare("SELECT station_group,readings FROM hourly_precipitation WHERE observed_at=?").bind(time).all();
    assert.deepEqual(new Set(groups.map(group => group.station_group)), rainGroups);
    for (const group of groups) {
      for (const [id, cells] of Object.entries(JSON.parse(group.readings))) {
        assert.equal(id.slice(0, 2), group.station_group);
        assert.ok(!storedRain.has(id), "Duplicate precipitation data for " + id);
        storedRain.set(id, cells);
      }
    }
    const expectedRain = new Map(rainStations.filter(({ id }) => rain.has(id)).map(({ id }) => [id, rain.get(id)]));
    assert.deepEqual(storedRain, expectedRain, "Nationwide precipitation at " + stamp(time));
    verifiedPrecipitationReadings += storedRain.size;
    if (amedasHours) await verifySnowfall(time, snowStations.length);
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
  await scheduled(combinedCron, end + hour + 20 * 60_000);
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
      db.prepare(`INSERT INTO hourly_precipitation(station_group,observed_at,readings,fetched_at,published_at)
        SELECT station_group,observed_at-?1,readings,fetched_at-?1,published_at-?1 FROM hourly_precipitation
        WHERE observed_at BETWEEN ?2 AND ?3`).bind(i * day, slots[0], end),
      ...(amedasHours ? [
        db.prepare(`INSERT INTO hourly_snowfall(station_id,observed_at,value,quality,state,fetched_at,published_at)
          SELECT station_id,observed_at-?1,value,quality,state,fetched_at-?1,published_at-?1
          FROM hourly_snowfall WHERE observed_at BETWEEN ?2 AND ?3`).bind(i * day, slots[0], end),
        db.prepare(`INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at)
          SELECT observed_at-?1,source_url,digest,last_attempt_at-?1 FROM hourly_snowfall_ingests
          WHERE observed_at BETWEEN ?2 AND ?3`).bind(i * day, slots[0], end),
      ] : []),
    ]);
  }
  await scheduled("17 18 * * *", latest);
  const size = await db.prepare("SELECT count(*) AS n, min(observed_at) AS oldest FROM observations").all();
  assert.equal(size.results[0].n, snowStations.length * 336);
  assert.equal(size.results[0].oldest, end - 335 * hour);
  const retainedRain = await db.prepare("SELECT count(*) AS n,min(observed_at) AS oldest FROM hourly_precipitation").first();
  assert.deepEqual(retainedRain, { n: rainGroups.size * 336, oldest: end - 335 * hour });
  let snowfallRows = 0;
  if (amedasHours) {
    const retained = await db.prepare("SELECT count(*) AS n, min(observed_at) AS oldest FROM hourly_snowfall").first();
    assert.equal(retained.n, snowStations.length * 336);
    assert.equal(retained.oldest, end - 335 * hour);
    const retainedHours = await db.prepare("SELECT count(*) AS n,min(observed_at) AS oldest FROM hourly_snowfall_ingests").first();
    assert.deepEqual(retainedHours, { n: 336, oldest: end - 335 * hour });
    snowfallRows = retained.n;
  }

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
  assert.equal(ranking.total, snowStations.length);
  await profile("search", () => query.search({ query: "長野" }));
  function verifyPublishedRain(observation, id) {
    const time = Date.parse(observation.observedAt);
    const expected = referenceRain.get(time % day).get(id) ?? Array(16).fill(null);
    assert.deepEqual(observation.precipitationPeriods.map(metric => metric.hours), [1, 3, 6, 12, 24, 48, 72]);
    const metrics = [...observation.precipitationPeriods, observation.precipitationToday];
    assert.ok(metrics.every(metric => metric.unit === "mm"));
    assert.deepEqual(metrics.flatMap(metric => [metric.value, metric.quality]), expected, stamp(time) + " " + id);
  }
  const snowLatest = await profile("latest", () => query.latest("48141"));
  verifyPublishedRain(snowLatest.observation, "48141");
  const rainLatest = await profile("rainOnlyLatest", () => query.latest(rainOnlyId));
  verifyPublishedRain(rainLatest.observation, rainOnlyId);
  const history = await profile("history", () => query.history("48141", 336));
  assert.equal(history.observations.length, 336);
  assert.ok(history.observations.every(item => item.publishedAt));
  if (amedasHours) assert.ok(history.observations.every(item => item.snowfall1h.publishedAt && item.snowfall1h.observedAt === item.observedAt));
  history.observations.forEach(observation => verifyPublishedRain(observation, "48141"));
  const rainHistory = await profile("rainOnlyHistory", () => query.history(rainOnlyId, 336));
  assert.equal(rainHistory.observations.length, 336);
  rainHistory.observations.forEach(observation => verifyPublishedRain(observation, rainOnlyId));
  const projectedQueryReadsPerDay = 2000 * reads.ranking + 1000 * (reads.search +
    Math.max(reads.latest, reads.rainOnlyLatest) + Math.max(reads.history, reads.rainOnlyHistory));
  console.log(JSON.stringify({
    verifiedHours: 24, restored: [...skipped].map(stamp), stations: stations.length, snowStations: snowStations.length,
    precipitationStations: rainStations.length, verifiedStationHoursOfPrecipitation: verifiedPrecipitationReadings,
    hourlyPrecipitationGroupsAfterDay15: retainedRain.n, rawFiles: objects.length,
    verifiedHourlySnowfallHours: amedasHours, hourlySnowfallRowsAfterDay15: snowfallRows,
    rawBytes: objects.reduce((sum, entry) => sum + entry.size, 0), rowsAfterDay15: size.results[0].n,
    d1BytesAfterExpiry: size.meta.size_after, logicalReadsPerUncachedQuery: reads,
    projectedQueryReadsPerDay,
  }, null, 2));
  assert.ok(projectedQueryReadsPerDay <= 4_000_000, "Uncached queries alone exceed the release budget");
} finally {
  await runtime.dispose();
}
