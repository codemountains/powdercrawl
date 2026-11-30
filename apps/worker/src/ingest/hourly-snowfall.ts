import { hourlySnowfallSourceUrl, parseHourlySnowfall } from '@powdercrawl/snow-data/jma/hourly-snowfall';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { digest, readJmaBody } from './store';
import { measureCron, measureD1, type Usage } from './usage';

// A slower fetch must not overwrite a correction published after its initial read.
const sameRevision = "(SELECT digest FROM hourly_snowfall_ingests WHERE observed_at=?1) IS ?2";

async function publish(db: D1Database, hour: number, attempt: number, usage: Usage) {
  const url = hourlySnowfallSourceUrl(hour);
  const { results: [previous] } = await measureD1(usage, db.prepare(
    'SELECT digest FROM hourly_snowfall_ingests WHERE observed_at=?').bind(hour).all<{ digest: string | null }>());
  usage.fetches++;
  // The timestamp is encoded in this URL only. A redirect could select another hour.
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(25_000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('AMeDAS map: HTTP ' + response.status);
  }
  const bytes = await readJmaBody(response);
  const fetchedAt = Date.now();
  const { results: ids } = await measureD1(usage, db.prepare(
    'SELECT id FROM stations WHERE active=1 ORDER BY id').all<{ id: string }>());
  const stations = new Set(ids.map(row => row.id));
  if (!stations.size) throw new Error('snow station master is empty');
  const readings = parseHourlySnowfall(bytes, stations);
  // Hash only the requested snow values, in station order. The map also contains
  // unrelated weather measurements whose corrections do not change this dataset.
  const rows = JSON.stringify(Array.from(readings, ([id, reading]) =>
    [id, reading.value, reading.quality, reading.state]));
  const revision = await digest(new TextEncoder().encode(rows));
  usage.files = 1;
  usage.stations = stations.size;
  if (revision === previous?.digest) return;
  const old = previous?.digest ?? null;
  const publishedAt = Date.now();
  await measureD1(usage, db.batch([
    db.prepare(`INSERT INTO hourly_snowfall(station_id,observed_at,value,quality,state,fetched_at,published_at)
      SELECT value->>0,?1,value->>1,value->>2,value->>3,?4,?5 FROM json_each(?3) WHERE ${sameRevision}
      ON CONFLICT(station_id,observed_at) DO UPDATE SET value=excluded.value,quality=excluded.quality,
        state=excluded.state,fetched_at=excluded.fetched_at,published_at=excluded.published_at
      WHERE (value,quality,state) IS NOT (excluded.value,excluded.quality,excluded.state)`)
      .bind(hour, old, rows, fetchedAt, publishedAt),
    db.prepare(`INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at)
      SELECT ?1,?3,?4,?5 WHERE ${sameRevision}
      ON CONFLICT(observed_at) DO UPDATE SET digest=excluded.digest,last_attempt_at=excluded.last_attempt_at`)
      .bind(hour, old, url, revision, attempt),
  ]));
}

async function missedHour(db: D1Database, now: number, usage: Usage) {
  const first = Math.ceil((now - DAY) / HOUR) * HOUR;
  const last = Math.floor(now / HOUR) * HOUR - HOUR;
  const { results: [row] } = await measureD1(usage, db.prepare(`WITH RECURSIVE hours(t) AS (
      SELECT ?1 UNION ALL SELECT t+?3 FROM hours WHERE t < ?2
    ) SELECT t FROM hours LEFT JOIN hourly_snowfall_ingests s ON s.observed_at=t
      WHERE s.digest IS NULL AND (s.last_attempt_at IS NULL OR s.last_attempt_at <= ?4)
      ORDER BY t LIMIT 1`).bind(first, last, HOUR, now - HOUR).all<{ t: number }>());
  return row?.t;
}

export async function scheduledHourlySnowfall(now: number, db: D1Database) {
  await measureCron('hourly_snowfall', async usage => {
    const hour = Math.floor(now / HOUR) * HOUR;
    const minute = new Date(now).getUTCMinutes();
    // Newly published maps may be delayed or corrected. Independent slots keep
    // the eight hourly CSVs publishable when the map is unavailable and vice versa.
    let target: number | undefined;
    if (minute === 54) target = hour;
    else if (minute === 7) target = hour - HOUR;
    else {
      target = await missedHour(db, now, usage);
      if (target === undefined && minute === 47) target = hour - 23 * HOUR;
    }
    if (target === undefined) return;
    usage.target = target;
    try {
      await publish(db, target, now, usage);
    } catch (error) {
      // Leave prior good revisions intact, and avoid repeatedly fetching the
      // same failed hour while other missing hours still need recovery.
      try {
        await measureD1(usage, db.prepare(`INSERT INTO hourly_snowfall_ingests(observed_at,source_url,last_attempt_at)
          VALUES (?,?,?) ON CONFLICT(observed_at) DO UPDATE SET last_attempt_at=excluded.last_attempt_at
          WHERE digest IS NULL AND last_attempt_at < excluded.last_attempt_at`)
          .bind(target, hourlySnowfallSourceUrl(target), now).run());
      } catch {
        usage.usageComplete = false;
      }
      throw error;
    }
  });
}
