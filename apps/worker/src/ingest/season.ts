import { expectedSeasonDate, parseSeason, seasonSourceUrl, type SeasonReading } from '@powdercrawl/snow-data/jma/season';
import { canBeSuspended, HOUR, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import { digest, readJmaBody, type IngestEnv } from './store';
import { emptyUsage, measureCron, measureD1, type Usage } from './usage';

interface SeasonFile {
  readings: () => SeasonReading[];
  digest: string;
  fetchedAt: number;
  key: string | null;
}

interface Publication { end_date: string; digest: string; raw_key: string | null; checked_for: number }

async function loadSeason(env: IngestEnv, endDate: string, previous: Publication | undefined,
  stations: Set<string>, usage: Usage, checkedFor: number | null): Promise<SeasonFile> {
  const url = seasonSourceUrl(endDate);
  const prefix = 'raw/season/' + endDate + '/smsnd';
  // A retry can resume a changed file even if the Worker died before its D1 commit.
  // The first morning publication can also resume a raw file saved by the legacy schedule.
  const initial = checkedFor === null || (!previous && checkedFor - jstDayStart(checkedFor) === 5 * HOUR);
  const recoveryKey = initial ? prefix + '.csv' : prefix + '-' + checkedFor + '.csv';
  async function recover() {
    usage.r2Gets++;
    const object = await env.RAW.get(recoveryKey);
    if (!object) return null;
    const bytes = await object.arrayBuffer();
    return {
      readings: () => parseSeason(bytes, endDate, stations), key: recoveryKey,
      digest: object.customMetadata?.sha256 ?? await digest(bytes),
      fetchedAt: Number(object.customMetadata?.fetchedAt ?? object.uploaded.getTime()),
    };
  }
  if (checkedFor !== null || !previous) {
    const saved = await recover();
    if (saved) return saved;
  }
  usage.fetches++;
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  const fetchedAt = Date.now();
  if (!response.ok) {
    await response.body?.cancel();
    if ((response.status === 404 || response.status === 410) && canBeSuspended('snc', Date.parse(endDate + 'T12:00:00+09:00'))) {
      return { readings: () => [], digest: 'suspended', key: null, fetchedAt };
    }
    throw new Error('smsnd: JMA HTTP ' + response.status);
  }
  const bytes = await readJmaBody(response);
  const sha256 = await digest(bytes);
  if (sha256 === previous?.digest) {
    return { readings: () => parseSeason(bytes, endDate, stations), key: previous.raw_key, digest: sha256, fetchedAt };
  }
  const readings = parseSeason(bytes, endDate, stations);
  const key = checkedFor === null && previous ? prefix + '-' + sha256 + '.csv' : recoveryKey;
  usage.r2Puts++;
  const stored = await env.RAW.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'text/csv; charset=Shift_JIS' },
    customMetadata: { sourceUrl: url, fetchedAt: String(fetchedAt), sha256 },
  });
  if (stored) usage.bytesStored += bytes.byteLength;
  else if (key === recoveryKey) {
    const saved = await recover();
    if (!saved) throw new Error('smsnd: concurrent raw write unavailable');
    return saved;
  }
  return { key, readings: () => readings, digest: sha256, fetchedAt };
}

// A delayed invocation may overlap the next day or another correction.
// An incoming scheduled slot takes precedence over all earlier slots for its report.
// Manual refreshes compare both the digest and completed slot they originally read.
const canPublish = `NOT EXISTS (SELECT 1 FROM season_publication
  WHERE end_date > ?1 OR (end_date = ?1 AND (checked_for > ?3 OR (checked_for = ?3 AND (?2 IS NULL OR digest <> ?2)))))`;

export async function ingestSeason(env: IngestEnv, endDate: string, refresh = false, usage = emptyUsage(),
  checkedFor: number | null = null): Promise<Usage> {
  const { results: [previous] } = await measureD1(usage, env.DB.prepare(
    'SELECT end_date,digest,raw_key,checked_for FROM season_publication WHERE id=1').all<Publication>());
  if (previous && (previous.end_date > endDate || (previous.end_date === endDate &&
    (!refresh || (checkedFor !== null && previous.checked_for >= checkedFor))))) return usage;
  if (env.RAW_WRITES_ENABLED === 'false') throw new Error('R2 operations suspended by RAW_WRITES_ENABLED');
  const { results: ids } = await measureD1(usage, env.DB.prepare('SELECT id FROM stations WHERE active=1').all<{ id: string }>());
  const stations = new Set(ids.map(row => row.id));
  if (!stations.size) throw new Error('snow station master is empty');
  const sameDay = previous?.end_date === endDate ? previous : undefined;
  const file = await loadSeason(env, endDate, sameDay, stations, usage, checkedFor);
  if (file.digest === sameDay?.digest) {
    if (checkedFor === null) return usage;
    const result = await measureD1(usage, env.DB.prepare(`UPDATE season_publication SET checked_for=?1
      WHERE id=1 AND end_date=?2 AND digest=?3 AND checked_for<?1`).bind(checkedFor, endDate, file.digest).run());
    if (result.meta.changes) return usage;
    // A concurrent slot committed after we loaded the digest. Apply this complete snapshot
    // if the competing slot was older; the transaction guard handles a newer one.
  }
  const readings = file.readings();
  usage.files = file.key ? 1 : 0;
  usage.stations = readings.length;
  const rows = JSON.stringify(readings.map(r => [r.stationId, r.startDate, r.value, r.quality, r.state]));
  const generation = checkedFor === null ? (sameDay?.digest ?? '') : null;
  const slot = checkedFor ?? sameDay?.checked_for ?? 0;
  const publishedAt = Date.now();
  await measureD1(usage, env.DB.batch([
    env.DB.prepare(`DELETE FROM season_readings WHERE ${canPublish}
      AND station_id NOT IN (SELECT value->>0 FROM json_each(?4))`).bind(endDate, generation, slot, rows),
    env.DB.prepare(`INSERT INTO season_readings (station_id,start_date,snowfall,quality,state)
      SELECT value->>0,value->>1,value->>2,value->>3,value->>4 FROM json_each(?4) WHERE ${canPublish}
      ON CONFLICT(station_id) DO UPDATE SET start_date=excluded.start_date,snowfall=excluded.snowfall,
        quality=excluded.quality,state=excluded.state
      WHERE (start_date,snowfall,quality,state) IS NOT (excluded.start_date,excluded.snowfall,excluded.quality,excluded.state)`)
      .bind(endDate, generation, slot, rows),
    env.DB.prepare(`INSERT INTO ingest_events (event_at,observed_at,outcome,file_count)
      SELECT ?4,?5,?6,?7 WHERE ${canPublish}`).bind(endDate, generation, slot, publishedAt,
        Date.parse(endDate + 'T00:00:00+09:00'), file.key ? 'season_published' : 'season_suspended', usage.files),
    env.DB.prepare(`INSERT INTO season_publication (id,end_date,digest,raw_key,fetched_at,published_at,checked_for)
      SELECT 1,?1,?4,?5,?6,?7,?3 WHERE ${canPublish}
      ON CONFLICT(id) DO UPDATE SET end_date=excluded.end_date,digest=excluded.digest,raw_key=excluded.raw_key,
        fetched_at=excluded.fetched_at,published_at=excluded.published_at,
        checked_for=excluded.checked_for`)
      .bind(endDate, generation, slot, file.digest, file.key, file.fetchedAt, publishedAt),
  ]));
  return usage;
}

export async function scheduledSeason(now: number, env: IngestEnv): Promise<void> {
  const endDate = expectedSeasonDate(now);
  await measureCron('season', async usage => {
    usage.target = Date.parse(endDate + 'T00:00:00+09:00');
    try {
      await ingestSeason(env, endDate, true, usage, Math.floor(now / HOUR) * HOUR);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      try {
        await measureD1(usage, env.DB.prepare(`INSERT INTO ingest_events (event_at,observed_at,outcome,file_count,detail)
          VALUES (?,?,'season_failed',?,?)`).bind(Date.now(), usage.target, usage.files, detail.slice(0, 500)).run());
      } catch {
        usage.usageComplete = false;
      }
      throw error;
    }
  });
}
