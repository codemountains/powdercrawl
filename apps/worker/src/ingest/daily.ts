import { dailySnowRows, parseDailyCsv } from "@powdercrawl/snow-data/jma/csv";
import { canBeSuspended, dailySourceUrl, DAY, HOUR, jstDayStart, type DailyKind } from "@powdercrawl/snow-data/jma/source";
import { digest, readJmaBody, type IngestEnv } from "./store";
import { measureCron, measureD1, type Usage } from "./usage";

type Manifest = Record<DailyKind, string | null>;
interface Staged { kind: DailyKind; hash: string | null; fetched_at: number }
interface Check { env: IngestEnv; usage: Usage; day: number; checkedFor: number; stations: Set<string> }

async function download(check: Check, kind: DailyKind, previousHash: string | null | undefined, staged: Staged | undefined) {
  const { day, checkedFor, stations, env, usage } = check;
  const key = (hash: string) => `raw/daily/${day}/${kind}-${hash}.csv`;
  if (staged) {
    if (staged.hash === null) return { kind, fetchedAt: staged.fetched_at, rows: null, hash: null };
    usage.r2Gets++;
    const object = await env.RAW.get(key(staged.hash));
    if (object) {
      const rows = parseDailyCsv(kind, await object.arrayBuffer(), day, stations);
      usage.files++;
      return { kind, fetchedAt: staged.fetched_at, rows, hash: staged.hash };
    }
  }
  const url = dailySourceUrl(kind, day);
  usage.fetches++;
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  const fetchedAt = Date.now();
  // Record the content address before the PUT. A retry can resume an existing object,
  // or fetch again if the Worker stopped just before storing it.
  async function stage(hash: string | null) {
    await measureD1(usage, env.DB.prepare(`INSERT INTO daily_staging(checked_for,day,kind,hash,fetched_at)
      SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS (SELECT 1 FROM daily_ingests WHERE day=?2 AND checked_for>=?1)
      ON CONFLICT(checked_for,day,kind) DO UPDATE SET hash=excluded.hash,fetched_at=excluded.fetched_at`)
      .bind(checkedFor, day, kind, hash, fetchedAt).run());
  }
  if (!response.ok) {
    await response.body?.cancel();
    if ((response.status === 404 || response.status === 410) && day >= jstDayStart(checkedFor) - 7 * DAY && canBeSuspended(kind, day)) {
      await stage(null);
      return { kind, fetchedAt, rows: null, hash: null };
    }
    throw new Error(`${kind}: daily JMA HTTP ${response.status}`);
  }
  const bytes = await readJmaBody(response);
  const rows = parseDailyCsv(kind, bytes, day, stations);
  const hash = await digest(bytes);
  await stage(hash);
  if (hash !== previousHash || staged) {
    usage.r2Puts++;
    const stored = await env.RAW.put(key(hash), bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "text/csv; charset=Shift_JIS" },
      customMetadata: { sourceUrl: url, sha256: hash, fetchedAt: String(fetchedAt) },
    });
    if (stored) usage.bytesStored += bytes.byteLength;
  }
  usage.files++;
  return { kind, fetchedAt, rows, hash };
}

const writeRows = `INSERT INTO daily_observations
  (station_id, day, snow_depth_max, snow_depth_max_quality, snow_depth_max_status,
    snowfall_24h_max, snowfall_24h_max_quality, snowfall_24h_max_status, fetched_at, published_at, source_kind)
  SELECT value->>0, ?1, value->>1, value->>2, value->>3, value->>4, value->>5, value->>6, ?3, ?4, 'daily'
  FROM json_each(?5)
  WHERE NOT EXISTS (SELECT 1 FROM daily_ingests WHERE day=?1 AND checked_for>=?2)
  ON CONFLICT(station_id,day) DO UPDATE SET
    snow_depth_max=excluded.snow_depth_max, snow_depth_max_quality=excluded.snow_depth_max_quality,
    snow_depth_max_status=excluded.snow_depth_max_status, snowfall_24h_max=excluded.snowfall_24h_max,
    snowfall_24h_max_quality=excluded.snowfall_24h_max_quality, snowfall_24h_max_status=excluded.snowfall_24h_max_status,
    fetched_at=excluded.fetched_at, published_at=excluded.published_at, source_kind=excluded.source_kind
  WHERE (snow_depth_max,snow_depth_max_quality,snow_depth_max_status,snowfall_24h_max,snowfall_24h_max_quality,snowfall_24h_max_status,source_kind)
    IS NOT (excluded.snow_depth_max,excluded.snow_depth_max_quality,excluded.snow_depth_max_status,
            excluded.snowfall_24h_max,excluded.snowfall_24h_max_quality,excluded.snowfall_24h_max_status,excluded.source_kind)`;

export function isDailyReleaseHour(now: number): boolean {
  return [1, 5, 13, 19].includes(Math.floor((now - jstDayStart(now)) / HOUR));
}

export function scheduledDaily(now: number, env: IngestEnv) {
  return measureCron("daily", async usage => {
    const today = jstDayStart(now);
    const hour = Math.floor((now - today) / HOUR);
    const release = isDailyReleaseHour(now);
    if (!release && (hour < 6 || hour > 12)) throw new RangeError("Unexpected daily collection hour");
    // 01 JST is the final update for the same report as the preceding 05/13/19 slots.
    // The legacy 06 JST trigger and the 07–12 JST historical checks use the 05 JST release.
    const daysAgo = release ? (hour === 1 ? 2 : 1) : hour - 5;
    const day = today - daysAgo * DAY;
    const checkedFor = today + (release ? hour : 5) * HOUR;
    usage.target = day;
    try {
      await ingestDay(env, day, checkedFor, usage, true);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      try {
        await measureD1(usage, env.DB.prepare(`INSERT INTO ingest_events(event_at,observed_at,outcome,file_count,detail)
          VALUES(?,?,'daily_failed',?,?)`).bind(Date.now(), day, usage.files, detail.slice(0, 500)).run());
      } catch {
        usage.usageComplete = false;
      }
      throw error;
    }
  });
}

export async function ingestDay(env: IngestEnv, day: number, checkedFor: number, usage: Usage, checkCorrections = false) {
  const { results: [previous] } = await measureD1(usage, env.DB.prepare(
    "SELECT checked_for,manifest FROM daily_ingests WHERE day=?"
  ).bind(day).all<{ checked_for: number; manifest: string }>());
  if (previous && (!checkCorrections || previous.checked_for >= checkedFor)) return;
  if (env.RAW_WRITES_ENABLED === "false") throw new Error("R2 operations suspended by RAW_WRITES_ENABLED");
  const stationsResult = await measureD1(usage, env.DB.prepare("SELECT id FROM stations WHERE active=1").all<{ id: string }>());
  const stations = new Set(stationsResult.results.map(row => row.id));
  usage.stations = stations.size;
  if (!stations.size) throw new Error("snow station master is empty");
  const manifest: Manifest | null = previous ? JSON.parse(previous.manifest) : null;
  const staging = await measureD1(usage, env.DB.prepare("SELECT kind,hash,fetched_at FROM daily_staging WHERE day=? AND checked_for=?")
    .bind(day, checkedFor).all<Staged>());
  const check = { env, usage, day, checkedFor, stations };
  const files = await Promise.allSettled((["mxsnc", "sndall"] as const).map(kind =>
    download(check, kind, manifest?.[kind], staging.results.find(row => row.kind === kind))));
  const [depth, snow] = files.map(file => {
    if (file.status === "rejected") throw file.reason;
    return file.value;
  });
  const rows = dailySnowRows(stations, depth, snow);
  const newManifest: Manifest = { mxsnc: depth.hash, sndall: snow.hash };
  await measureD1(usage, env.DB.batch([
    env.DB.prepare(writeRows).bind(day, checkedFor, Math.max(depth.fetchedAt, snow.fetchedAt), Date.now(), JSON.stringify(rows)),
    // SQLite changes() refers to the row upsert immediately before this statement in the same transaction.
    env.DB.prepare("UPDATE web_revision SET version=version+1 WHERE id=1 AND changes()>0"),
    env.DB.prepare(`INSERT INTO daily_ingests(day,checked_for,manifest) VALUES (?,?,?)
      ON CONFLICT(day) DO UPDATE SET checked_for=excluded.checked_for,manifest=excluded.manifest
      WHERE checked_for<excluded.checked_for`).bind(day, checkedFor, JSON.stringify(newManifest)),
    env.DB.prepare("DELETE FROM daily_staging WHERE checked_for<=? AND day=?").bind(checkedFor, day),
  ]));
}
