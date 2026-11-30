import { expectedSeasonDate, parseSeason, seasonSourceUrl, type SeasonReading } from '@powdercrawl/snow-data/jma/season';
import { canBeSuspended } from '@powdercrawl/snow-data/jma/source';
import { digest, readJmaBody, type IngestEnv } from './store';
import { emptyUsage, measureCron, measureD1, type Usage } from './usage';

interface SeasonFile {
  readings: SeasonReading[];
  digest: string;
  fetchedAt: number;
  key: string | null;
}

async function loadSeason(env: IngestEnv, endDate: string, publishedDigest: string | undefined,
  stations: Set<string>, usage: Usage): Promise<SeasonFile | null> {
  const url = seasonSourceUrl(endDate);
  const initialKey = 'raw/season/' + endDate + '/smsnd.csv';
  async function recoverInitial() {
    usage.r2Gets++;
    const object = await env.RAW.get(initialKey);
    if (!object) return null;
    const bytes = await object.arrayBuffer();
    return {
      readings: parseSeason(bytes, endDate, stations), key: initialKey,
      digest: object.customMetadata?.sha256 ?? await digest(bytes),
      fetchedAt: Number(object.customMetadata?.fetchedAt ?? object.uploaded.getTime()),
    };
  }
  if (!publishedDigest) {
    const initial = await recoverInitial();
    if (initial) return initial;
  }
  usage.fetches++;
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  const fetchedAt = Date.now();
  if (!response.ok) {
    await response.body?.cancel();
    if ((response.status === 404 || response.status === 410) && canBeSuspended('snc', Date.parse(endDate + 'T12:00:00+09:00'))) {
      return publishedDigest === 'suspended' ? null : { readings: [], digest: 'suspended', key: null, fetchedAt };
    }
    throw new Error('smsnd: JMA HTTP ' + response.status);
  }
  const bytes = await readJmaBody(response);
  const sha256 = await digest(bytes);
  if (sha256 === publishedDigest) return null;
  const readings = parseSeason(bytes, endDate, stations);
  const key = publishedDigest ? 'raw/season/' + endDate + '/smsnd-' + sha256 + '.csv' : initialKey;
  usage.r2Puts++;
  const stored = await env.RAW.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'text/csv; charset=Shift_JIS' },
    customMetadata: { sourceUrl: url, fetchedAt: String(fetchedAt), sha256 },
  });
  if (stored) usage.bytesStored += bytes.byteLength;
  else if (!publishedDigest) {
    const initial = await recoverInitial();
    if (!initial) throw new Error('smsnd: concurrent raw write unavailable');
    return initial;
  }
  return { key, readings, digest: sha256, fetchedAt };
}

// A delayed invocation may overlap the next day or another correction.
// Evaluate the same publication guard on every statement in the D1 transaction.
const canPublish = `NOT EXISTS (SELECT 1 FROM season_publication
  WHERE end_date > ?1 OR (end_date = ?1 AND digest <> ?2))`;

export async function ingestSeason(env: IngestEnv, endDate: string, refresh = false, usage = emptyUsage()): Promise<Usage> {
  const { results: [previous] } = await measureD1(usage, env.DB.prepare(
    'SELECT end_date, digest FROM season_publication WHERE id=1').all<{ end_date: string; digest: string }>());
  if (previous && (previous.end_date > endDate || (previous.end_date === endDate && !refresh))) return usage;
  if (env.RAW_WRITES_ENABLED === 'false') throw new Error('R2 operations suspended by RAW_WRITES_ENABLED');
  const { results: ids } = await measureD1(usage, env.DB.prepare('SELECT id FROM stations WHERE active=1').all<{ id: string }>());
  const stations = new Set(ids.map(row => row.id));
  if (!stations.size) throw new Error('snow station master is empty');
  const previousDigest = previous?.end_date === endDate ? previous.digest : undefined;
  const file = await loadSeason(env, endDate, previousDigest, stations, usage);
  if (!file) return usage;
  usage.files = file.key ? 1 : 0;
  usage.stations = file.readings.length;
  const rows = JSON.stringify(file.readings.map(r => [r.stationId, r.startDate, r.value, r.quality, r.state]));
  const generation = previousDigest ?? '';
  const publishedAt = Date.now();
  await measureD1(usage, env.DB.batch([
    env.DB.prepare(`DELETE FROM season_readings WHERE ${canPublish}
      AND station_id NOT IN (SELECT value->>0 FROM json_each(?3))`).bind(endDate, generation, rows),
    env.DB.prepare(`INSERT INTO season_readings (station_id,start_date,snowfall,quality,state)
      SELECT value->>0,value->>1,value->>2,value->>3,value->>4 FROM json_each(?3) WHERE ${canPublish}
      ON CONFLICT(station_id) DO UPDATE SET start_date=excluded.start_date,snowfall=excluded.snowfall,
        quality=excluded.quality,state=excluded.state
      WHERE (start_date,snowfall,quality,state) IS NOT (excluded.start_date,excluded.snowfall,excluded.quality,excluded.state)`)
      .bind(endDate, generation, rows),
    env.DB.prepare(`INSERT INTO ingest_events (event_at,observed_at,outcome,file_count)
      SELECT ?3,?4,?5,?6 WHERE ${canPublish}`).bind(endDate, generation, publishedAt,
        Date.parse(endDate + 'T00:00:00+09:00'), file.key ? 'season_published' : 'season_suspended', usage.files),
    env.DB.prepare(`INSERT INTO season_publication (id,end_date,digest,raw_key,fetched_at,published_at)
      SELECT 1,?1,?3,?4,?5,?6 WHERE ${canPublish}
      ON CONFLICT(id) DO UPDATE SET end_date=excluded.end_date,digest=excluded.digest,raw_key=excluded.raw_key,
        fetched_at=excluded.fetched_at,published_at=excluded.published_at`)
      .bind(endDate, generation, file.digest, file.key, file.fetchedAt, publishedAt),
  ]));
  return usage;
}

export async function scheduledSeason(now: number, env: IngestEnv): Promise<void> {
  const endDate = expectedSeasonDate(now);
  await measureCron('season', async usage => {
    usage.target = Date.parse(endDate + 'T00:00:00+09:00');
    try {
      // Replaying the primary slot checks a JMA correction; successful retry slots stay idle.
      await ingestSeason(env, endDate, new Date(now).getUTCMinutes() === 15, usage);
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
