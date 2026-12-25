import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { dailySnowRows, parseDailyCsv } from '@powdercrawl/snow-data/jma/csv';
import type { JmaIssue } from '@powdercrawl/snow-data/jma/issues';
import { dailyCheck } from '@powdercrawl/snow-data/jma/release-slots';
import {
  canBeSuspended,
  DAY,
  type DailyCsvKind,
  type DailyKind,
  dailySourceUrl,
  jstDayStart,
} from '@powdercrawl/snow-data/jma/source';
import { recordingFailure, settleAll } from './shared/failures';
import { fetchJma, isUnpublished, readJmaBody } from './shared/fetch';
import { issueState, issueWrites } from './shared/issues';
import { precipitationGroups } from './shared/precipitation';
import { activeStations, assertRawWrites, type IngestEnv, putRaw, readRaw } from './shared/raw';
import { emptyUsage, measureCron, measureD1, type Usage } from './shared/usage';

type Manifest = Record<DailyKind, string | null>;
interface Staged {
  kind: DailyCsvKind;
  hash: string | null;
  fetched_at: number;
}
interface Check {
  issues: JmaIssue[];
  env: IngestEnv;
  usage: Usage;
  day: number;
  checkedFor: number;
  stations: Set<string>;
}

async function download<K extends DailyCsvKind>(
  check: Check,
  kind: K,
  previousHash: string | null | undefined,
  staged: Staged | undefined,
) {
  const { day, checkedFor, stations, env, usage } = check;
  const key = (hash: string) => `raw/daily/${day}/${kind}-${hash}.csv`;
  if (staged) {
    if (staged.hash === null) return { kind, fetchedAt: staged.fetched_at, rows: null, hash: null };
    const raw = await readRaw(env, key(staged.hash), usage);
    if (raw) {
      const rows = parseDailyCsv(kind, raw.bytes, day, stations, check.issues);
      usage.files++;
      return { kind, fetchedAt: staged.fetched_at, rows, hash: staged.hash };
    }
  }
  const url = dailySourceUrl(kind, day);
  usage.fetches++;
  const response = await fetchJma(url);
  const fetchedAt = Date.now();
  async function stage(hash: string | null) {
    const ingests = kind === 'predaily' ? 'daily_precipitation_ingests' : 'daily_ingests';
    await measureD1(
      usage,
      env.DB.prepare(`INSERT INTO daily_staging(checked_for,day,kind,hash,fetched_at)
      SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS (SELECT 1 FROM ${ingests} WHERE day=?2 AND checked_for>=?1)
      ON CONFLICT(checked_for,day,kind) DO UPDATE SET hash=excluded.hash,fetched_at=excluded.fetched_at`)
        .bind(checkedFor, day, kind, hash, fetchedAt)
        .run(),
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (
      isUnpublished(response) &&
      day >= jstDayStart(checkedFor) - 7 * DAY &&
      kind !== 'predaily' &&
      canBeSuspended(kind, day)
    ) {
      await stage(null);
      return { kind, fetchedAt, rows: null, hash: null };
    }
    throw new Error(`${kind}: daily JMA HTTP ${response.status}`);
  }
  const bytes = await readJmaBody(response);
  const rows = parseDailyCsv(kind, bytes, day, stations, check.issues);
  const hash = await sha256Hex(bytes);
  await stage(hash);
  if (hash !== previousHash || staged) {
    await putRaw(env, key(hash), bytes, { sourceUrl: url, sha256: hash, fetchedAt }, usage);
  }
  usage.files++;
  return { kind, fetchedAt, rows, hash };
}

// Corrections may repair the same release slot. Only replace the version
// we inspected, never a competing repair or a later scheduled release.
const canWriteSnow = `NOT EXISTS (SELECT 1 FROM daily_ingests WHERE day=?1 AND
  (checked_for>?2 OR (checked_for=?2 AND manifest IS NOT ?3)))`;
const canWriteRain = `NOT EXISTS (SELECT 1 FROM daily_precipitation_ingests WHERE day=?1 AND
  (checked_for>?2 OR (checked_for=?2 AND hash IS NOT ?3)))`;

const writeRows = `INSERT INTO daily_observations
  (station_id, day, snow_depth_max, snow_depth_max_quality, snow_depth_max_status,
    snowfall_24h_max, snowfall_24h_max_quality, snowfall_24h_max_status, fetched_at, published_at, source_kind)
  SELECT value->>0, ?1, value->>1, value->>2, value->>3, value->>4, value->>5, value->>6, ?4, ?5, 'daily'
  FROM json_each(?6)
  WHERE ${canWriteSnow}
  ON CONFLICT(station_id,day) DO UPDATE SET
    snow_depth_max=excluded.snow_depth_max, snow_depth_max_quality=excluded.snow_depth_max_quality,
    snow_depth_max_status=excluded.snow_depth_max_status, snowfall_24h_max=excluded.snowfall_24h_max,
    snowfall_24h_max_quality=excluded.snowfall_24h_max_quality, snowfall_24h_max_status=excluded.snowfall_24h_max_status,
    fetched_at=excluded.fetched_at, published_at=excluded.published_at, source_kind=excluded.source_kind
  WHERE (snow_depth_max,snow_depth_max_quality,snow_depth_max_status,snowfall_24h_max,snowfall_24h_max_quality,snowfall_24h_max_status,source_kind)
    IS NOT (excluded.snow_depth_max,excluded.snow_depth_max_quality,excluded.snow_depth_max_status,
            excluded.snowfall_24h_max,excluded.snowfall_24h_max_quality,excluded.snowfall_24h_max_status,excluded.source_kind)`;

export function scheduledDaily(now: number, env: IngestEnv) {
  return measureCron('daily', async (usage) => {
    const { day, checkedFor } = dailyCheck(now);
    usage.target = day;
    await recordingFailure(
      usage,
      () => ingestDay(env, day, { checkedFor, usage, checkCorrections: true }),
      (detail) =>
        measureD1(
          usage,
          env.DB.prepare(`INSERT INTO ingest_events(event_at,observed_at,outcome,file_count,detail)
        VALUES(?,?,'daily_failed',?,?)`)
            .bind(Date.now(), day, usage.files, detail)
            .run(),
        ),
    );
  });
}

export interface DayOptions {
  checkedFor: number;
  usage?: Usage;
  checkCorrections?: boolean;
}

export async function ingestDay(
  env: IngestEnv,
  day: number,
  { checkedFor, usage = emptyUsage(), checkCorrections = false }: DayOptions,
) {
  const {
    results: [previous],
  } = await measureD1(
    usage,
    env.DB.prepare(`SELECT checked_for,manifest, ${issueState('daily')} AS partial FROM daily_ingests WHERE day=?1`)
      .bind(day)
      .all<{ checked_for: number; manifest: string; partial: number | null }>(),
  );
  if (previous && !previous.partial && (!checkCorrections || previous.checked_for >= checkedFor)) return;
  if (previous?.partial) {
    if (checkCorrections && previous.checked_for > checkedFor) return;
    checkedFor = Math.max(previous.checked_for, checkedFor);
  }
  const guard = [day, checkedFor, previous?.partial ? previous.manifest : null];
  const issues: JmaIssue[] = [];
  assertRawWrites(env);
  const stations = await activeStations(env.DB, usage);
  usage.stations = stations.size;
  const manifest: Manifest | null = previous ? JSON.parse(previous.manifest) : null;
  const staging = await measureD1(
    usage,
    env.DB.prepare("SELECT kind,hash,fetched_at FROM daily_staging WHERE day=? AND checked_for=? AND kind!='predaily'")
      .bind(day, checkedFor)
      .all<Staged>(),
  );
  const check = { env, usage, day, checkedFor, stations, issues };
  const [depth, snow] = await settleAll(
    (['mxsnc', 'sndall'] as const).map((kind) =>
      download(
        check,
        kind,
        manifest?.[kind],
        staging.results.find((row) => row.kind === kind),
      ),
    ),
  );
  const rows = dailySnowRows(stations, depth, snow);
  const newManifest: Manifest = { mxsnc: depth.hash, sndall: snow.hash };
  if (previous?.checked_for === checkedFor && previous.manifest === JSON.stringify(newManifest)) {
    if (previous.partial) usage.quarantined = true;
    return;
  }
  await measureD1(
    usage,
    env.DB.batch([
      env.DB.prepare(writeRows).bind(
        ...guard,
        Math.max(depth.fetchedAt, snow.fetchedAt),
        Date.now(),
        JSON.stringify(rows),
      ),
      // SQLite changes() refers to the row upsert immediately before this statement in the same transaction.
      env.DB.prepare('UPDATE web_revision SET version=version+1 WHERE id=1 AND changes()>0'),
      ...issueWrites(env.DB, usage, 'daily', day, previous?.partial ?? null, issues, canWriteSnow, guard),
      env.DB.prepare(`INSERT INTO daily_ingests(day,checked_for,manifest) SELECT ?1,?2,?4 WHERE ${canWriteSnow}
      ON CONFLICT(day) DO UPDATE SET checked_for=excluded.checked_for,manifest=excluded.manifest`).bind(
        ...guard,
        JSON.stringify(newManifest),
      ),
      env.DB.prepare("DELETE FROM daily_staging WHERE checked_for<=? AND day=? AND kind!='predaily'").bind(
        checkedFor,
        day,
      ),
    ]),
  );
}

export function scheduledDailyPrecipitation(now: number, env: IngestEnv) {
  return measureCron('daily_precipitation', async (usage) => {
    const { day, checkedFor } = dailyCheck(now);
    usage.target = day;
    await recordingFailure(
      usage,
      () => ingestDailyPrecipitation(env, day, { checkedFor, usage, checkCorrections: true }),
      (detail) =>
        measureD1(
          usage,
          env.DB.prepare(`INSERT INTO ingest_events(event_at,observed_at,outcome,file_count,detail)
        VALUES(?,?,'daily_precipitation_failed',?,?)`)
            .bind(Date.now(), day, usage.files, detail)
            .run(),
        ),
    );
  });
}

export async function ingestDailyPrecipitation(
  env: IngestEnv,
  day: number,
  { checkedFor, usage = emptyUsage(), checkCorrections = false }: DayOptions,
) {
  const {
    results: [previous],
  } = await measureD1(
    usage,
    env.DB.prepare(`
    SELECT i.checked_for,i.hash, ${issueState('predaily')} AS partial FROM precipitation_start s
    LEFT JOIN daily_precipitation_ingests i ON i.day=?1 WHERE s.id=1 AND s.day<=?1`)
      .bind(day)
      .all<{ checked_for: number | null; hash: string | null; partial: number | null }>(),
  );
  if (!previous) return;
  if (previous.checked_for !== null) {
    if (!previous.partial && (!checkCorrections || previous.checked_for >= checkedFor)) return;
    if (checkCorrections && previous.checked_for > checkedFor) return;
    checkedFor = Math.max(previous.checked_for, checkedFor);
  }
  const issues: JmaIssue[] = [];
  assertRawWrites(env);
  const { results } = await measureD1(
    usage,
    env.DB.prepare(`SELECT id FROM stations WHERE is_active=1
    AND EXISTS (SELECT 1 FROM json_each(elements) WHERE value='precipitation') ORDER BY id`).all<{ id: string }>(),
  );
  const stations = new Set(results.map((row) => row.id));
  const stage = await measureD1(
    usage,
    env.DB.prepare("SELECT kind,hash,fetched_at FROM daily_staging WHERE day=? AND checked_for=? AND kind='predaily'")
      .bind(day, checkedFor)
      .all<Staged>(),
  );
  const file = await download(
    { day, checkedFor, stations, env, usage, issues },
    'predaily',
    previous.hash,
    stage.results[0],
  );
  if (!file.rows || !file.hash) throw new Error('predaily: missing daily precipitation file');
  if (previous.checked_for === checkedFor && previous.hash === file.hash) {
    if (previous.partial) usage.quarantined = true;
    return;
  }
  usage.stations = stations.size;
  const groups = precipitationGroups(stations, file.rows);
  const guard = [day, checkedFor, previous.partial ? previous.hash : null];
  await measureD1(
    usage,
    env.DB.batch([
      env.DB.prepare(`INSERT INTO daily_precipitation (station_group,day,readings,fetched_at,published_at)
      SELECT key,?1,value,?4,?5 FROM json_each(?6)
      WHERE ${canWriteRain}
      ON CONFLICT(station_group,day) DO UPDATE SET readings=excluded.readings,
        fetched_at=excluded.fetched_at,published_at=excluded.published_at
      WHERE readings IS NOT excluded.readings`).bind(...guard, file.fetchedAt, Date.now(), groups),
      env.DB.prepare('UPDATE web_revision SET version=version+1 WHERE id=1 AND changes()>0'),
      ...issueWrites(env.DB, usage, 'predaily', day, previous.partial, issues, canWriteRain, guard),
      env.DB.prepare(`INSERT INTO daily_precipitation_ingests(day,checked_for,hash) SELECT ?1,?2,?4 WHERE ${canWriteRain}
      ON CONFLICT(day) DO UPDATE SET checked_for=excluded.checked_for,hash=excluded.hash`).bind(...guard, file.hash),
      env.DB.prepare("DELETE FROM daily_staging WHERE checked_for<=? AND day=? AND kind='predaily'").bind(
        checkedFor,
        day,
      ),
    ]),
  );
}
