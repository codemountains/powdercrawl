import { observationRows, parseCsv, type ParsedFile } from "@powdercrawl/snow-data/jma/csv";
import { canBeSuspended, DAY, kinds, sourceUrl, type Kind } from "@powdercrawl/snow-data/jma/source";
import { emptyUsage, measureD1, type Usage } from "./usage";

export type IngestEnv = Pick<Env, "DB" | "RAW"> & { RAW_WRITES_ENABLED?: string };

interface RawVersion {
  key: string;
  sha256: string;
  fetchedAt: number;
}
type Manifest = Partial<Record<Kind, RawVersion | null>>;
type Loaded = Omit<ParsedFile, "rows"> & { rows: () => ParsedFile["rows"]; version: RawVersion | null };

const maxFileSize = 2 * 1024 * 1024;
export async function readJmaBody(response: Response): Promise<ArrayBuffer> {
  if (!response.body) throw new Error("missing JMA response body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxFileSize) {
      await reader.cancel();
      throw new Error("JMA response exceeds size limit");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

export async function digest(bytes: BufferSource): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, n => n.toString(16).padStart(2, "0")).join("");
}

async function loadFile(
  env: IngestEnv, hour: number, kind: Kind, stations: Set<string>, previous: Manifest | null, usage: Usage,
): Promise<Loaded> {
  const url = sourceUrl(kind, hour);
  const key = `raw/${hour}/${kind}.csv`;
  // Until the initial commit, a deterministic immutable key recovers each successful
  // download even if the Worker stopped between writing the object and publishing D1.
  async function saved(): Promise<Loaded | null> {
    usage.r2Gets++;
    const object = await env.RAW.get(key);
    if (!object) return null;
    const bytes = await object.arrayBuffer();
    const fetchedAt = Number(object.customMetadata?.fetchedAt ?? object.uploaded.getTime());
    const sha256 = object.customMetadata?.sha256 ?? await digest(bytes);
    return { kind, fetchedAt, rows: () => parseCsv(kind, bytes, hour, stations), version: { key, sha256, fetchedAt } };
  }
  if (!previous) {
    const raw = await saved();
    if (raw) return raw;
  }
  usage.fetches++;
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  const fetchedAt = Date.now();
  if (!response.ok) {
    await response.body?.cancel();
    // Beyond JMA's publication window a 404 can mean the file has expired.
    if ((response.status === 404 || response.status === 410) && hour >= fetchedAt - DAY && canBeSuspended(kind, hour)) {
      return { kind, rows: () => null, fetchedAt, version: null };
    }
    throw new Error(`${kind}: JMA HTTP ${response.status}`);
  }
  const bytes = await readJmaBody(response);
  const sha256 = await digest(bytes);
  const oldVersion = previous?.[kind];
  if (oldVersion?.sha256 === sha256) {
    // A matching digest identifies bytes validated in the previous transaction.
    // Decode these bytes only if another product changed and the hour needs rebuilding.
    return { kind, rows: () => parseCsv(kind, bytes, hour, stations), fetchedAt: oldVersion.fetchedAt, version: oldVersion };
  }
  const rows = parseCsv(kind, bytes, hour, stations);

  // Corrections get separate immutable objects. A D1 reader always sees one entire revision.
  const objectKey = previous ? `raw/${hour}/${kind}-${sha256}.csv` : key;
  usage.r2Puts++;
  const stored = await env.RAW.put(objectKey, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "text/csv; charset=Shift_JIS" },
    customMetadata: { sourceUrl: url, sha256, fetchedAt: String(fetchedAt) },
  });
  if (stored) usage.bytesStored += bytes.byteLength;
  if (!stored && !previous) {
    const winner = await saved();
    if (!winner) throw new Error(`${kind}: concurrent raw write unavailable`);
    return winner;
  }
  return { kind, rows: () => rows, fetchedAt, version: { key: objectKey, sha256, fetchedAt } };
}

const matchesGeneration = "coalesce((SELECT manifest FROM ingest_hours WHERE observed_at = ?1), '') = ?2";
const writeRows = `
  INSERT INTO observations
    (station_id, observed_at, snow_depth, snow_depth_quality, snowfall_24h, snowfall_24h_quality,
     snow_depth_status, snowfall_24h_status, extras, fetched_at, published_at)
  SELECT value->>0, ?1, value->>1, value->>2, value->>3, value->>4,
         value->>5, value->>6, value->>7, ?3, ?4 FROM json_each(?5)
  WHERE ${matchesGeneration}
  ON CONFLICT(station_id, observed_at) DO UPDATE SET
    snow_depth = excluded.snow_depth, snow_depth_quality = excluded.snow_depth_quality,
    snowfall_24h = excluded.snowfall_24h, snowfall_24h_quality = excluded.snowfall_24h_quality,
    snow_depth_status = excluded.snow_depth_status, snowfall_24h_status = excluded.snowfall_24h_status,
    extras = excluded.extras, fetched_at = excluded.fetched_at, published_at = excluded.published_at
  WHERE (snow_depth, snow_depth_quality, snowfall_24h, snowfall_24h_quality, snow_depth_status, snowfall_24h_status, extras)
    IS NOT (excluded.snow_depth, excluded.snow_depth_quality, excluded.snowfall_24h, excluded.snowfall_24h_quality,
            excluded.snow_depth_status, excluded.snowfall_24h_status, excluded.extras)`;

/** Replay can explicitly re-fetch a completed hour to pick up a JMA correction. */
export async function ingestHour(
  env: IngestEnv, hour: number, refresh = false, usage = emptyUsage(),
  { deferSuspension = false, finalCheckAt }: { deferSuspension?: boolean; finalCheckAt?: number } = {},
): Promise<Usage> {
  if (env.RAW_WRITES_ENABLED === "false") throw new Error("R2 operations suspended by RAW_WRITES_ENABLED");
  const { results: [old] } = await measureD1(usage, env.DB.prepare("SELECT manifest FROM ingest_hours WHERE observed_at = ?")
    .bind(hour).all<{ manifest: string }>());
  if (old && !refresh) return usage;
  const { results: ids } = await measureD1(usage, env.DB.prepare("SELECT id FROM stations WHERE active = 1").all<{ id: string }>());
  const stations = new Set(ids.map(row => row.id));
  if (!stations.size) throw new Error("snow station master is empty");
  const previous: Manifest | null = old ? JSON.parse(old.manifest) : null;
  usage.stations = stations.size;
  const files: Loaded[] = [];
  // Leave connections available for D1 and R2. Wait for all outstanding writes even on failure.
  for (let start = 0; start < kinds.length; start += 4) {
    const results = await Promise.allSettled(kinds.slice(start, start + 4).map(kind =>
      loadFile(env, hour, kind, stations, previous, usage)));
    for (const result of results) {
      if (result.status === "fulfilled") {
        files.push(result.value);
        if (result.value.version) usage.files++;
      }
    }
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  if (deferSuspension && files.some(file => file.version === null)) return usage;
  const manifest = JSON.stringify(Object.fromEntries(files.map(file => [file.kind, file.version])));
  // A concurrent publication can supersede these downloads. Only the matching
  // revision qualifies, including when all eight files were unchanged.
  const finalCheck = finalCheckAt === undefined ? null : env.DB.prepare(`INSERT INTO hourly_final_checks(observed_at, checked_at)
    SELECT observed_at, ?3 FROM ingest_hours WHERE observed_at = ?1 AND manifest = ?2
    ON CONFLICT(observed_at) DO NOTHING`).bind(hour, manifest, finalCheckAt);
  const clearFailure = env.DB.prepare(`DELETE FROM ingest_failures WHERE observed_at = ?1
    AND EXISTS (SELECT 1 FROM ingest_hours WHERE observed_at = ?1 AND manifest = ?2)`)
    .bind(hour, manifest);
  if (old?.manifest === manifest) {
    if (finalCheck) await measureD1(usage, env.DB.batch([finalCheck, clearFailure]));
    return usage;
  }
  const fetchedAt = Math.max(...files.map(f => f.fetchedAt));
  const publishedAt = Date.now();
  const observations = observationRows(stations, files.map(file => ({ ...file, rows: file.rows() })));
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < observations.length; offset += 40) {
    const rows = observations.slice(offset, offset + 40).map(({ stationId, snowDepth, snowfall24h, extras }) => [
      stationId, snowDepth.value, snowDepth.quality, snowfall24h.value, snowfall24h.quality,
      snowDepth.state, snowfall24h.state, JSON.stringify(extras),
    ]);
    statements.push(env.DB.prepare(writeRows).bind(hour, old?.manifest ?? "", fetchedAt, publishedAt,
      JSON.stringify(rows)));
  }
  statements.push(env.DB.prepare(`INSERT INTO ingest_events (event_at, observed_at, outcome, file_count)
    SELECT ?3, ?1, 'published', ?4 WHERE ${matchesGeneration}`)
    .bind(hour, old?.manifest ?? "", publishedAt, usage.files));
  statements.push(env.DB.prepare(`INSERT INTO ingest_hours (observed_at, manifest, published_at)
    SELECT ?1, ?3, ?4 WHERE ${matchesGeneration}
    ON CONFLICT(observed_at) DO UPDATE SET manifest = excluded.manifest, published_at = excluded.published_at`)
    .bind(hour, old?.manifest ?? "", manifest, publishedAt));
  statements.push(clearFailure);
  if (finalCheck) statements.push(finalCheck);
  await measureD1(usage, env.DB.batch(statements));
  return usage;
}
