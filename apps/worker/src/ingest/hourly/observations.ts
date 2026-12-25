import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { observationRows, type ParsedFile, parseCsv } from '@powdercrawl/snow-data/jma/csv';
import type { JmaIssue } from '@powdercrawl/snow-data/jma/issues';
import { canBeSuspended, DAY, type Kind, kinds, sourceUrl } from '@powdercrawl/snow-data/jma/source';
import { fetchJma, isUnpublished, readJmaBody } from '../shared/fetch';
import { issueState, issueWrites } from '../shared/issues';
import { precipitationGroups } from '../shared/precipitation';
import { assertRawWrites, type IngestEnv, putRaw, readRaw } from '../shared/raw';
import { emptyUsage, measureD1, type Usage } from '../shared/usage';
import { extremeProducts, isExtremeProduct, weatherExtremeGroups } from './weather-extremes';

interface RawVersion {
  key: string;
  sha256: string;
  fetchedAt: number;
}
type Manifest = Partial<Record<Kind, RawVersion | null>>;
type Loaded = Omit<ParsedFile, 'rows'> & { rows: () => Promise<ParsedFile['rows']>; version: RawVersion | null };
type StationSet = () => Promise<Set<string>>;

async function loadFile(
  env: IngestEnv,
  hour: number,
  kind: Kind,
  stations: StationSet,
  previous: Manifest | null,
  usage: Usage,
  issues: JmaIssue[],
): Promise<Loaded> {
  const url = sourceUrl(kind, hour);
  const key = `raw/${hour}/${kind}.csv`;
  async function saved(): Promise<Loaded | null> {
    const raw = await readRaw(env, key, usage);
    if (!raw) return null;
    const { bytes, sha256, fetchedAt } = raw;
    return {
      kind,
      fetchedAt,
      rows: async () => parseCsv(kind, bytes, hour, await stations(), issues),
      version: { key, sha256, fetchedAt },
    };
  }
  if (!previous) {
    const raw = await saved();
    if (raw) return raw;
  }
  usage.fetches++;
  const response = await fetchJma(url);
  const fetchedAt = Date.now();
  if (!response.ok) {
    await response.body?.cancel();
    // Beyond JMA's publication window a 404 can mean the file has expired.
    if (isUnpublished(response) && hour >= fetchedAt - DAY && canBeSuspended(kind, hour)) {
      return { kind, rows: async () => null, fetchedAt, version: null };
    }
    throw new Error(`${kind}: JMA HTTP ${response.status}`);
  }
  const bytes = await readJmaBody(response);
  const sha256 = await sha256Hex(bytes);
  const oldVersion = previous?.[kind];
  if (oldVersion?.sha256 === sha256) {
    return {
      kind,
      rows: async () => parseCsv(kind, bytes, hour, await stations(), issues),
      fetchedAt: oldVersion.fetchedAt,
      version: oldVersion,
    };
  }
  const downloadedIssues: JmaIssue[] = [];
  const rows = parseCsv(kind, bytes, hour, await stations(), downloadedIssues);

  const objectKey = previous ? `raw/${hour}/${kind}-${sha256}.csv` : key;
  const stored = await putRaw(env, objectKey, bytes, { sourceUrl: url, sha256, fetchedAt }, usage);
  if (!stored && !previous) {
    const winner = await saved();
    if (!winner) throw new Error(`${kind}: concurrent raw write unavailable`);
    return winner;
  }
  issues.push(...downloadedIssues);
  return { kind, rows: async () => rows, fetchedAt, version: { key: objectKey, sha256, fetchedAt } };
}

const matchesGeneration = "coalesce((SELECT manifest FROM ingest_hours WHERE observed_at = ?1), '') = ?2";
function groupUpsert(table: 'hourly_precipitation' | 'hourly_weather_extremes') {
  return `INSERT INTO ${table}
    (station_group, observed_at, readings, fetched_at, published_at)
    SELECT key, ?1, value, ?3, ?4 FROM json_each(?5) WHERE ${matchesGeneration}
    ON CONFLICT(station_group, observed_at) DO UPDATE SET readings=excluded.readings,
      fetched_at=excluded.fetched_at, published_at=excluded.published_at
    WHERE readings IS NOT excluded.readings`;
}
const writePrecipitation = groupUpsert('hourly_precipitation');
const writeWeatherExtremes = groupUpsert('hourly_weather_extremes');

const recordExtremes = `INSERT INTO hourly_weather_extreme_ingests (observed_at, manifest)
  SELECT ?1, ?2 WHERE ${matchesGeneration}
  ON CONFLICT(observed_at) DO UPDATE SET manifest=excluded.manifest WHERE manifest IS NOT excluded.manifest`;

const recordPrecipitation = `INSERT INTO hourly_precipitation_ingests (observed_at, hash)
  SELECT ?1, ?3 WHERE ${matchesGeneration}
  ON CONFLICT(observed_at) DO UPDATE SET hash=excluded.hash WHERE hash IS NOT excluded.hash`;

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

export interface HourOptions {
  refresh?: boolean;
  usage?: Usage;
  /** Publish nothing if a snow CSV is missing; it may still appear at the normal publication time. */
  deferSuspension?: boolean;
  finalCheckAt?: number;
}

export async function ingestHour(
  env: IngestEnv,
  hour: number,
  { refresh = false, usage = emptyUsage(), deferSuspension = false, finalCheckAt }: HourOptions = {},
): Promise<Usage> {
  assertRawWrites(env);
  const {
    results: [slot],
  } = await measureD1(
    usage,
    env.DB.prepare(`SELECT h.manifest, ${issueState('hourly')} AS partial, s.first_hour, p.hash, w.first_hour AS weather_start, e.manifest AS weather_manifest
    FROM precipitation_start s CROSS JOIN weather_start w LEFT JOIN ingest_hours h ON h.observed_at=?1
    LEFT JOIN hourly_weather_extreme_ingests e ON e.observed_at=?1
    LEFT JOIN hourly_precipitation_ingests p ON p.observed_at=?1 WHERE s.id=1`)
      .bind(hour)
      .all<{
        manifest: string | null;
        partial: number | null;
        first_hour: number;
        hash: string | null;
        weather_start: number;
        weather_manifest: string | null;
      }>(),
  );
  // Refresh quarantined hours from JMA, bypassing the immutable raw revision.
  if (slot.partial) refresh = true;
  const issues: JmaIssue[] = [];
  const previous: Manifest | null = slot.manifest ? JSON.parse(slot.manifest) : null;
  const previousRain = previous?.preall;
  const needsRain = hour >= slot.first_hour && previousRain && slot.hash !== previousRain.sha256;
  const withWeather = hour >= slot.weather_start;
  const needsExtremes = withWeather && slot.manifest && slot.manifest !== slot.weather_manifest;
  if (slot.manifest && !refresh && !needsRain && !needsExtremes) return usage;
  const coverage = hour < slot.first_hour ? 'AND snow_id IS NOT NULL' : '';
  let master: Promise<{ stations: Set<string>; allStations: Set<string> }> | undefined;
  const readMaster = () =>
    (master ??= measureD1(
      usage,
      env.DB.prepare(`SELECT id, snow_id FROM stations WHERE is_active=1 ${coverage} ORDER BY id`).all<{
        id: string;
        snow_id: string | null;
      }>(),
    ).then(({ results: active }) => {
      const stations = new Set(active.filter((station) => station.snow_id !== null).map((station) => station.id));
      if (!stations.size) throw new Error('snow station master is empty');
      const allStations = new Set(active.map((station) => station.id));
      usage.stations = allStations.size;
      return { stations, allStations };
    }));
  if (!slot.manifest || needsRain || needsExtremes) await readMaster();
  const restoreIssues = (found: JmaIssue[]) => {
    if (!found.length) return [];
    slot.partial = found.some((issue) => issue.reason === 'format') ? 1 : (slot.partial ?? 0);
    return issueWrites(env.DB, usage, 'hourly', hour, 'restore', found, matchesGeneration, [hour, slot.manifest]);
  };
  if (needsRain && slot.manifest) {
    const { stations, allStations } = await readMaster();
    // An older Worker can publish or correct the snow rows first. Restore the exact raw revision
    // it committed, using the same generation guard as the normal hourly transaction.
    const raw = await readRaw(env, previousRain.key, usage);
    if (!raw || raw.sha256 !== previousRain.sha256) throw new Error('preall: published raw revision unavailable');
    const found: JmaIssue[] = [];
    const readings = parseCsv('preall', raw.bytes, hour, allStations, found);
    await measureD1(
      usage,
      env.DB.batch([
        env.DB.prepare(writePrecipitation).bind(
          hour,
          slot.manifest,
          previousRain.fetchedAt,
          Date.now(),
          precipitationGroups(allStations, readings, stations),
        ),
        env.DB.prepare('UPDATE web_revision SET version=version+1 WHERE id=1 AND changes()>0'),
        ...restoreIssues(found),
        env.DB.prepare(recordPrecipitation).bind(hour, slot.manifest, previousRain.sha256),
        env.DB.prepare(`DELETE FROM ingest_failures WHERE observed_at=?1 AND ${matchesGeneration}`).bind(
          hour,
          slot.manifest,
        ),
      ]),
    );
    usage.files = 1;
  }
  if (needsExtremes && previous && slot.manifest) {
    const { stations, allStations } = await readMaster();
    // An older Worker may have published just the snow-station extras for this generation.
    const found: JmaIssue[] = [];
    const restored = await Promise.all(
      extremeProducts.map(async (kind) => {
        const version = previous[kind];
        const raw = version && (await readRaw(env, version.key, usage));
        if (!raw || raw.sha256 !== version.sha256) throw new Error(kind + ': published raw revision unavailable');
        return { kind, rows: parseCsv(kind, raw.bytes, hour, allStations, found), fetchedAt: version.fetchedAt };
      }),
    );
    await measureD1(
      usage,
      env.DB.batch([
        env.DB.prepare(writeWeatherExtremes).bind(
          hour,
          slot.manifest,
          Math.max(...restored.map((file) => file.fetchedAt)),
          Date.now(),
          weatherExtremeGroups(allStations, stations, restored),
        ),
        env.DB.prepare('UPDATE web_revision SET version=version+1 WHERE id=1 AND changes()>0'),
        ...restoreIssues(found),
        env.DB.prepare(recordExtremes).bind(hour, slot.manifest),
        env.DB.prepare(`DELETE FROM ingest_failures WHERE observed_at=?1 AND ${matchesGeneration}`).bind(
          hour,
          slot.manifest,
        ),
      ]),
    );
    usage.files += restored.length;
  }
  if (slot.manifest && !refresh) return usage;

  const files: Loaded[] = [];
  // Leave connections available for D1 and R2. Wait for all outstanding writes even on failure.
  for (let start = 0; start < kinds.length; start += 4) {
    const results = await Promise.allSettled(
      kinds
        .slice(start, start + 4)
        .map((kind) =>
          loadFile(
            env,
            hour,
            kind,
            kind === 'preall' || (withWeather && isExtremeProduct(kind))
              ? async () => (await readMaster()).allStations
              : async () => (await readMaster()).stations,
            previous,
            usage,
            issues,
          ),
        ),
    );
    for (const result of results) {
      if (result.status === 'fulfilled') {
        files.push(result.value);
        if (result.value.version) usage.files++;
      }
    }
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  if (deferSuspension && files.some((file) => file.version === null)) return usage;
  const manifest = JSON.stringify(Object.fromEntries(files.map((file) => [file.kind, file.version])));
  const finalCheck =
    finalCheckAt === undefined
      ? null
      : env.DB.prepare(`INSERT INTO hourly_final_checks(observed_at, checked_at)
    SELECT observed_at, ?3 FROM ingest_hours WHERE observed_at = ?1 AND manifest = ?2
    ON CONFLICT(observed_at) DO NOTHING`).bind(hour, manifest, finalCheckAt);
  const clearFailure = env.DB.prepare(`DELETE FROM ingest_failures WHERE observed_at = ?1
    AND EXISTS (SELECT 1 FROM ingest_hours WHERE observed_at = ?1 AND manifest = ?2)`).bind(hour, manifest);
  if (slot.manifest === manifest) {
    if (slot.partial) usage.quarantined = true;
    if (finalCheck) await measureD1(usage, env.DB.batch([finalCheck, clearFailure]));
    return usage;
  }
  const fetchedAt = Math.max(...files.map((f) => f.fetchedAt));
  const publishedAt = Date.now();
  const { stations, allStations } = await readMaster();
  const parsed = await Promise.all(files.map(async (file) => ({ ...file, rows: await file.rows() })));
  const observations = observationRows(stations, parsed);
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < observations.length; offset += 40) {
    const rows = observations
      .slice(offset, offset + 40)
      .map(({ stationId, snowDepth, snowfall24h, extras }) => [
        stationId,
        snowDepth.value,
        snowDepth.quality,
        snowfall24h.value,
        snowfall24h.quality,
        snowDepth.state,
        snowfall24h.state,
        JSON.stringify(extras),
      ]);
    statements.push(
      env.DB.prepare(writeRows).bind(hour, slot.manifest ?? '', fetchedAt, publishedAt, JSON.stringify(rows)),
    );
  }
  const precipitation = parsed.find((file) => file.kind === 'preall')!;
  if (hour >= slot.first_hour && precipitation.rows) {
    statements.push(
      env.DB.prepare(writePrecipitation).bind(
        hour,
        slot.manifest ?? '',
        precipitation.fetchedAt,
        publishedAt,
        precipitationGroups(allStations, precipitation.rows, stations),
      ),
    );
  }
  if (withWeather) {
    const extremes = parsed.filter((file) => isExtremeProduct(file.kind));
    statements.push(
      env.DB.prepare(writeWeatherExtremes).bind(
        hour,
        slot.manifest ?? '',
        Math.max(...extremes.map((file) => file.fetchedAt)),
        publishedAt,
        weatherExtremeGroups(allStations, stations, extremes),
      ),
    );
  }
  statements.push(
    env.DB.prepare(`INSERT INTO ingest_events (event_at, observed_at, outcome, file_count)
    SELECT ?3, ?1, 'published', ?4 WHERE ${matchesGeneration}`).bind(
      hour,
      slot.manifest ?? '',
      publishedAt,
      usage.files,
    ),
  );
  statements.push(
    ...issueWrites(env.DB, usage, 'hourly', hour, slot.partial, issues, matchesGeneration, [hour, slot.manifest ?? '']),
    env.DB.prepare(`INSERT INTO ingest_hours (observed_at, manifest, published_at)
    SELECT ?1, ?3, ?4 WHERE ${matchesGeneration}
    ON CONFLICT(observed_at) DO UPDATE SET manifest = excluded.manifest, published_at = excluded.published_at`).bind(
      hour,
      slot.manifest ?? '',
      manifest,
      publishedAt,
    ),
  );
  if (hour >= slot.first_hour && precipitation.version) {
    statements.push(env.DB.prepare(recordPrecipitation).bind(hour, manifest, precipitation.version.sha256));
  }
  if (withWeather) statements.push(env.DB.prepare(recordExtremes).bind(hour, manifest));
  statements.push(clearFailure);
  if (finalCheck) statements.push(finalCheck);
  await measureD1(usage, env.DB.batch(statements));
  usage.published = true;
  return usage;
}
