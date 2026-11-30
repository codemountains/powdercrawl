import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { canBeSuspended, HOUR, kinds, sourceUrl } from "@powdercrawl/snow-data/jma/source";
import { observationRows, parseCsv } from "@powdercrawl/snow-data/jma/csv";
import { ingestHour } from "../apps/worker/src/ingest/store";
import { scheduledIngestion } from "../apps/worker/src/ingest/jobs";

const midnight = Date.parse("2026-11-30T00:00:00+09:00");
const stations = new Set(["11016", "20356", "48141"]);
const root = new URL("../", import.meta.url);
const fixtures = new Map(await Promise.all(kinds.map(async kind => [
  kind, await readFile(new URL(`tests/fixtures/jma/202611300000-${kind}.csv`, root)),
] as const)));

test("Shift_JIS products, 24:00 JST, quality and upstream suspension", () => {
  const files = kinds.map(kind => ({
    kind, rows: parseCsv(kind, Uint8Array.from(fixtures.get(kind)!).buffer, midnight, stations), fetchedAt: midnight,
  }));
  const rows = observationRows(stations, files);
  assert.deepEqual(rows.find(row => row[0] === "11016")?.slice(1, 7), [2, 8, 3, 8, "observed", "observed"]);
  assert.deepEqual(rows.find(row => row[0] === "48141")?.slice(1, 3), [0, 8]);
  assert.deepEqual(rows.find(row => row[0] === "20356")?.slice(1, 7), [null, 1, null, 1, "missing", "missing"]);
  assert.throws(() => parseCsv("preall", Uint8Array.from(fixtures.get("preall")!).buffer, midnight + HOUR, stations), /wrong observation time/);
  assert.throws(() => parseCsv("snc", Uint8Array.from(fixtures.get("snc")!).buffer, midnight, new Set(["00000"])), /no matching stations/);
  assert.match(sourceUrl("snc", midnight), /snc00_202611300000\.csv$/);
  assert.equal(canBeSuspended("snc", midnight), false);
  const summer = Date.parse("2026-08-01T12:00:00+09:00");
  assert.equal(canBeSuspended("sndall", summer), true);
  assert.equal(canBeSuspended("preall", summer), false);
  assert.equal(observationRows(stations, files.map(f => ({ ...f, rows: f.kind === "snc" ? null : f.rows })))[0][5], "out_of_season");
});

test("an observed absence of snow has null depth and retains JMA quality", () => {
  const source = fixtures.get("snc")!.toString("latin1");
  const [header, ...rows] = source.split("\r\n");
  const sapporo = rows.find(line => line.startsWith("14163,"))!.split(",");
  assert.deepEqual([sapporo[3], sapporo[9], sapporo[10]], ["47412", "", "8"]);
  const ids = new Set(["14163"]);
  for (const [wmo, quality, expected] of [
    ["47412", "8", "no_phenomenon"], ["47412", "5", "no_phenomenon"], ["47412", "4", "no_phenomenon"],
    ["47412", "1", "missing"], ["", "8", "missing"],
  ]) {
    const cells = [...sapporo];
    cells[3] = wmo;
    cells[10] = quality;
    const bytes = Uint8Array.from(Buffer.from(header + "\r\n" + cells.join(","), "latin1")).buffer;
    const [row] = observationRows(ids, [
      { kind: "snc", rows: parseCsv("snc", bytes, midnight, ids), fetchedAt: midnight },
      { kind: "sndall", rows: new Map(), fetchedAt: midnight },
    ]);
    assert.deepEqual([row[1], row[2], row[5], row[6]], [null, Number(quality), expected, "missing"]);
  }
});

test("recover raw downloads, correct atomically, backfill three hours and expire data", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response() } }",
    d1Databases: ["DB"], r2Buckets: ["RAW"],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const raw = await mf.getR2Bucket("RAW");
  const env = { DB: db, RAW: raw };
  const migration = await readFile(new URL("migrations/0001_initial.sql", root), "utf8");
  await db.prepare("CREATE TABLE stations (id TEXT PRIMARY KEY, active INTEGER DEFAULT 1)").run();
  for (const sql of migration.replace(/^--.*$/gm, "").split(";").filter(s => s.trim())) await db.prepare(sql).run();
  await db.batch([...stations].map(id => db.prepare("INSERT INTO stations(id) VALUES (?)").bind(id)));

  let unavailable = true;
  let correction = false;
  const requested: string[] = [];
  const original = fetch;
  t.mock.method(globalThis, "fetch", async (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname !== "www.data.jma.go.jp") return original(input, init);
    const [, kind, stamp] = url.pathname.match(/\/(\w+)00_(\d{12})\.csv$/)!;
    requested.push(kind);
    if (kind === "gust" && unavailable) return new Response(null, { status: 503 });
    // Replace ASCII clock fields in the original Shift_JIS bytes, preserving all Japanese data.
    let data = fixtures.get(kind)!.toString("latin1");
    const time = [stamp.slice(0, 4), stamp.slice(4, 6), stamp.slice(6, 8), stamp.slice(8, 10), stamp.slice(10)].join(",");
    data = data.replaceAll("2026,11,29,24,00", time);
    if (correction && kind === "snc") {
      data = data.split("\r\n").map(row => {
        if (!row.startsWith("48141,")) return row;
        const cells = row.split(",");
        cells[9] = "7";
        cells[10] = "5";
        return cells.join(",");
      }).join("\r\n");
    }
    return new Response(Buffer.from(data, "latin1"));
  });

  await assert.rejects(scheduledIngestion("55 * * * *", midnight + 55 * 60_000, env), /503/);
  assert.equal(await db.prepare("SELECT count(*) FROM observations").first("count(*)"), 0);
  assert.equal((await raw.list()).objects.length, 7);
  unavailable = false;
  requested.length = 0;
  // Fail inside the D1 batch after all eight objects reached R2. Both observation
  // inserts and the publication event must roll back with the failed manifest write.
  await db.prepare(`CREATE TRIGGER fail_publication BEFORE INSERT ON ingest_hours
    BEGIN SELECT RAISE(ABORT, 'interrupted before publication'); END`).run();
  await assert.rejects(scheduledIngestion("0,5,10 * * * *", midnight + HOUR, env), /interrupted before publication/);
  assert.deepEqual(requested, ["gust"]);
  assert.equal((await raw.list()).objects.length, 8);
  assert.equal(await db.prepare("SELECT count(*) n FROM observations").first("n"), 0);
  assert.equal(await db.prepare("SELECT count(*) n FROM ingest_hours").first("n"), 0);
  await db.prepare("DROP TRIGGER fail_publication").run();
  requested.length = 0;
  await scheduledIngestion("0,5,10 * * * *", midnight + HOUR + 5 * 60_000, env);
  assert.deepEqual(requested, []);
  assert.deepEqual((await db.prepare("SELECT outcome FROM ingest_events ORDER BY event_at").all()).results,
    [{outcome: "failed"}, {outcome: "failed"}, {outcome: "published"}]);
  assert.equal(await db.prepare("SELECT count(*) FROM observations").first("count(*)"), 3);
  assert.equal((await ingestHour(env, midnight, true)).rowsWritten, 0);
  correction = true;
  const revised = await ingestHour(env, midnight, true);
  assert.equal(revised.r2Puts, 1);
  const read = () => db.prepare("SELECT snow_depth,snow_depth_quality FROM observations WHERE station_id='48141' AND observed_at=?").bind(midnight).first();
  assert.deepEqual(await read(), { snow_depth: 7, snow_depth_quality: 5 });

  // Simulate a day with three missing hours across midnight. Recovery should select oldest first.
  const now = midnight + 2 * HOUR;
  const missed = [midnight - 2 * HOUR, midnight - HOUR, midnight + HOUR];
  for (let hour = now - 23 * HOUR; hour < now; hour += HOUR) {
    if (!missed.includes(hour) && hour !== midnight) await ingestHour(env, hour);
  }
  for (const [i, hour] of missed.entries()) {
    await scheduledIngestion("20,30,40,50 * * * *", now + (20 + 10 * i) * 60_000, env);
    assert.equal(await db.prepare("SELECT count(*) n FROM observations WHERE observed_at=?").bind(hour).first("n"), 3);
  }
  assert.equal(await db.prepare("SELECT max(observed_at) m FROM ingest_hours").first("m"), missed.at(-1));
  // The next hour fails the primary run plus all three retries. A 20-minute
  // correction must not issue a fifth fetch while that unpublished hour is cooling down.
  unavailable = true;
  await assert.rejects(scheduledIngestion("55 * * * *", now + 55 * 60_000, env), /503/);
  const nextHour = now + HOUR;
  for (const minute of [0, 5, 10]) {
    await assert.rejects(scheduledIngestion("0,5,10 * * * *", nextHour + minute * 60_000, env), /503/);
  }
  requested.length = 0;
  await scheduledIngestion("20,30,40,50 * * * *", nextHour + 20 * 60_000, env);
  assert.deepEqual(requested, []);
  assert.equal(await db.prepare("SELECT attempts FROM ingest_failures WHERE observed_at=?").bind(now).first("attempts"), 4);

  await scheduledIngestion("17 18 * * *", midnight + 14 * 24 * HOUR, env);
  assert.equal(await read(), null);
  assert.equal(await db.prepare("SELECT count(*) n FROM observations").first("n"), 3);
  assert.ok(Number(await db.prepare("SELECT count(*) n FROM ingest_failures WHERE expired=1").first("n")) > 0);
});
