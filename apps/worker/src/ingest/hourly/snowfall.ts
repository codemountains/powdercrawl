import { sha256Hex } from '@powdercrawl/snow-data/digest';
import {
  hourlySnowfallSourceUrl,
  readStationMap,
  snowfallFromMap,
  weatherFromMap,
} from '@powdercrawl/snow-data/jma/hourly-snowfall';
import type { JmaIssue } from '@powdercrawl/snow-data/jma/issues';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { recordingFailure } from '../shared/failures';
import { fetchJma, readJmaBody } from '../shared/fetch';
import { issueState, issueWrites } from '../shared/issues';
import { measureCron, measureD1, type Usage } from '../shared/usage';

const sameRevision = '(SELECT digest FROM hourly_snowfall_ingests WHERE observed_at=?1) IS ?2';

export async function ingestStationMap(db: D1Database, hour: number, attempt: number, usage: Usage, backfill = false) {
  const url = hourlySnowfallSourceUrl(hour);
  const {
    results: [previous],
  } = await measureD1(
    usage,
    db
      .prepare(`SELECT w.first_hour, ${issueState('snow1h')} AS snow_issue, ${issueState('weather')} AS weather_issue,
    (SELECT digest FROM hourly_snowfall_ingests WHERE observed_at=?1) AS snow,
    (SELECT digest FROM hourly_weather_ingests WHERE observed_at=?1) AS weather FROM weather_start w WHERE id=1`)
      .bind(hour)
      .all<{
        first_hour: number;
        snow: string | null;
        weather: string | null;
        snow_issue: number | null;
        weather_issue: number | null;
      }>(),
  );
  const withWeather = backfill || hour >= previous.first_hour || !!previous.weather_issue;
  if (
    backfill &&
    previous.snow !== null &&
    previous.weather !== null &&
    !previous.snow_issue &&
    !previous.weather_issue
  )
    return;
  usage.fetches++;
  // The timestamp is encoded in this URL only. A redirect could select another hour.
  const response = await fetchJma(url, { redirect: 'manual' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('AMeDAS map: HTTP ' + response.status);
  }
  const bytes = await readJmaBody(response);
  const fetchedAt = Date.now();
  const { results: stations } = await measureD1(
    usage,
    db
      .prepare(
        'SELECT id,snow_id FROM stations WHERE is_active=1' +
          (withWeather ? '' : ' AND snow_id IS NOT NULL') +
          ' ORDER BY id',
      )
      .all<{ id: string; snow_id: string | null }>(),
  );
  const snowStations = new Set(stations.filter((s) => s.snow_id !== null).map((s) => s.id));
  const map = readStationMap(bytes);
  usage.files++;
  usage.stations = stations.length;

  // Rate-limit repeated repairs even if only weather is partial and the snow digest stays unchanged.
  if (previous.snow_issue || previous.weather_issue) {
    await measureD1(
      usage,
      db
        .prepare('UPDATE hourly_snowfall_ingests SET last_attempt_at=? WHERE observed_at=? AND last_attempt_at<?')
        .bind(attempt, hour, attempt)
        .run(),
    );
  }
  const writes = [
    publishSnowfall(db, hour, attempt, url, fetchedAt, previous.snow, previous.snow_issue, map, snowStations, usage),
  ];
  if (withWeather)
    writes.push(
      publishWeather(
        db,
        hour,
        fetchedAt,
        previous.weather,
        previous.weather_issue,
        map,
        stations.map((s) => s.id),
        usage,
      ),
    );
  for (const result of await Promise.allSettled(writes)) if (result.status === 'rejected') throw result.reason;
}

// Different malformed tuples may produce identical public cells. Include the
// quarantine in the revision so a correction to a legitimate null is published.
function mapDigest(rows: string, issues: JmaIssue[]) {
  return sha256Hex(new TextEncoder().encode(issues.length ? rows + JSON.stringify(issues) : rows));
}

async function publishSnowfall(
  db: D1Database,
  hour: number,
  attempt: number,
  url: string,
  fetchedAt: number,
  old: string | null,
  previousIssue: number | null,
  map: Record<string, unknown>,
  stations: Set<string>,
  usage: Usage,
) {
  const issues: JmaIssue[] = [];
  const readings = snowfallFromMap(map, stations, issues);
  const rows = JSON.stringify(
    Array.from(readings, ([id, reading]) => [id, reading.value, reading.quality, reading.state]),
  );
  const revision = await mapDigest(rows, issues);
  if (revision === old) {
    if (previousIssue) usage.quarantined = true;
    return;
  }
  const publishedAt = Date.now();
  await measureD1(
    usage,
    db.batch([
      db
        .prepare(`INSERT INTO hourly_snowfall(station_id,observed_at,value,quality,state,fetched_at,published_at)
      SELECT value->>0,?1,value->>1,value->>2,value->>3,?4,?5 FROM json_each(?3) WHERE ${sameRevision}
      ON CONFLICT(station_id,observed_at) DO UPDATE SET value=excluded.value,quality=excluded.quality,
        state=excluded.state,fetched_at=excluded.fetched_at,published_at=excluded.published_at
      WHERE (value,quality,state) IS NOT (excluded.value,excluded.quality,excluded.state)`)
        .bind(hour, old, rows, fetchedAt, publishedAt),
      ...issueWrites(db, usage, 'snow1h', hour, previousIssue, issues, sameRevision, [hour, old]),
      db
        .prepare(`INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at)
      SELECT ?1,?3,?4,?5 WHERE ${sameRevision}
      ON CONFLICT(observed_at) DO UPDATE SET digest=excluded.digest,last_attempt_at=excluded.last_attempt_at`)
        .bind(hour, old, url, revision, attempt),
    ]),
  );
}

async function publishWeather(
  db: D1Database,
  hour: number,
  fetchedAt: number,
  old: string | null,
  previousIssue: number | null,
  map: Record<string, unknown>,
  stations: string[],
  usage: Usage,
) {
  const issues: JmaIssue[] = [];
  const readings = weatherFromMap(map, stations, issues);
  const digest = await mapDigest(readings, issues);
  if (digest === old) {
    if (previousIssue) usage.quarantined = true;
    return;
  }
  const guard = '(SELECT digest FROM hourly_weather_ingests WHERE observed_at=?1) IS ?2';
  await measureD1(
    usage,
    db.batch([
      db
        .prepare(`INSERT INTO hourly_weather(station_group,observed_at,readings,fetched_at,published_at)
      SELECT key,?1,value,?4,?5 FROM json_each(?3) WHERE ${guard}
      ON CONFLICT(station_group,observed_at) DO UPDATE SET readings=excluded.readings,
        fetched_at=excluded.fetched_at,published_at=excluded.published_at WHERE readings IS NOT excluded.readings`)
        .bind(hour, old, readings, fetchedAt, Date.now()),
      ...issueWrites(db, usage, 'weather', hour, previousIssue, issues, guard, [hour, old]),
      db
        .prepare(`INSERT INTO hourly_weather_ingests(observed_at,digest) SELECT ?1,?3 WHERE ${guard}
      ON CONFLICT(observed_at) DO UPDATE SET digest=excluded.digest`)
        .bind(hour, old, digest),
    ]),
  );
}

async function missedHour(db: D1Database, now: number, usage: Usage) {
  const first = Math.ceil((now - DAY) / HOUR) * HOUR;
  const last = Math.floor(now / HOUR) * HOUR - HOUR;
  const {
    results: [row],
  } = await measureD1(
    usage,
    db
      .prepare(`WITH RECURSIVE hours(t) AS (
      SELECT ?1 UNION ALL SELECT t+?3 FROM hours WHERE t < ?2
    ) SELECT t FROM hours LEFT JOIN hourly_snowfall_ingests s ON s.observed_at=t
      CROSS JOIN weather_start w
    WHERE (s.digest IS NULL OR (t>=w.first_hour AND NOT EXISTS (SELECT 1 FROM hourly_weather_ingests WHERE observed_at=t))
       OR EXISTS (SELECT 1 FROM jma_issues WHERE dataset IN ('snow1h','weather') AND target=t AND partial=1 AND resolved_at IS NULL))
    AND (s.last_attempt_at IS NULL OR s.last_attempt_at <= ?4)
      ORDER BY t LIMIT 1`)
      .bind(first, last, HOUR, now - HOUR)
      .all<{ t: number }>(),
  );
  return row?.t;
}

export async function scheduledHourlySnowfall(now: number, db: D1Database) {
  await measureCron('hourly_snowfall', async (usage) => {
    const hour = Math.floor(now / HOUR) * HOUR;
    const minute = new Date(now).getUTCMinutes();
    let target: number | undefined;
    if (minute === 54) target = hour;
    else if (minute === 7) target = hour - HOUR;
    else {
      target = await missedHour(db, now, usage);
      if (target === undefined && minute === 47) target = hour - 23 * HOUR;
    }
    if (target === undefined) return;
    usage.target = target;
    await recordingFailure(
      usage,
      () => ingestStationMap(db, target, now, usage),
      () =>
        measureD1(
          usage,
          db
            .prepare(`INSERT INTO hourly_snowfall_ingests(observed_at,source_url,last_attempt_at)
        VALUES (?,?,?) ON CONFLICT(observed_at) DO UPDATE SET last_attempt_at=excluded.last_attempt_at
        WHERE last_attempt_at < excluded.last_attempt_at`)
            .bind(target, hourlySnowfallSourceUrl(target), now)
            .run(),
        ),
    );
  });
}
