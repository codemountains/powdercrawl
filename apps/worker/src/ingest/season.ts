import { sha256Hex } from '@powdercrawl/snow-data/digest';
import type { JmaIssue } from '@powdercrawl/snow-data/jma/issues';
import { jstHour, morningReleaseHour } from '@powdercrawl/snow-data/jma/release-slots';
import {
  expectedSeasonDate,
  parseSeason,
  type SeasonReading,
  seasonSourceUrl,
} from '@powdercrawl/snow-data/jma/season';
import { canBeSuspended, HOUR } from '@powdercrawl/snow-data/jma/source';
import { recordingFailure } from './shared/failures';
import { fetchJma, isUnpublished, readJmaBody } from './shared/fetch';
import { issueState, issueWrites } from './shared/issues';
import { activeStations, assertRawWrites, type IngestEnv, putRaw, readRaw } from './shared/raw';
import { emptyUsage, measureCron, measureD1, type Usage } from './shared/usage';

interface SeasonFile {
  readings: () => SeasonReading[];
  digest: string;
  fetchedAt: number;
  key: string | null;
}

interface Publication {
  partial: number | null;
  end_date: string;
  digest: string;
  raw_key: string | null;
  checked_for: number;
}

async function loadSeason(
  env: IngestEnv,
  endDate: string,
  previous: Publication | undefined,
  stations: Set<string>,
  usage: Usage,
  checkedFor: number | null,
  issues: JmaIssue[],
): Promise<SeasonFile> {
  const url = seasonSourceUrl(endDate);
  const prefix = 'raw/season/' + endDate + '/smsnd';
  const initial = checkedFor === null || (!previous && jstHour(checkedFor) === morningReleaseHour);
  const recoveryKey = initial ? prefix + '.csv' : prefix + '-' + checkedFor + '.csv';
  async function recover() {
    const raw = await readRaw(env, recoveryKey, usage);
    if (!raw) return null;
    const { bytes, sha256, fetchedAt } = raw;
    return {
      readings: () => parseSeason(bytes, endDate, stations, issues),
      key: recoveryKey,
      digest: sha256,
      fetchedAt,
    };
  }
  if (checkedFor !== null || !previous) {
    const saved = await recover();
    if (saved) return saved;
  }
  usage.fetches++;
  const response = await fetchJma(url);
  const fetchedAt = Date.now();
  if (!response.ok) {
    await response.body?.cancel();
    if (isUnpublished(response) && canBeSuspended('snc', Date.parse(endDate + 'T12:00:00+09:00'))) {
      return { readings: () => [], digest: 'suspended', key: null, fetchedAt };
    }
    throw new Error('smsnd: JMA HTTP ' + response.status);
  }
  const bytes = await readJmaBody(response);
  const sha256 = await sha256Hex(bytes);
  if (sha256 === previous?.digest) {
    return {
      readings: () => parseSeason(bytes, endDate, stations, issues),
      key: previous.raw_key,
      digest: sha256,
      fetchedAt,
    };
  }
  const downloadedIssues: JmaIssue[] = [];
  const readings = parseSeason(bytes, endDate, stations, downloadedIssues);
  const key = checkedFor === null && previous ? prefix + '-' + sha256 + '.csv' : recoveryKey;
  const stored = await putRaw(env, key, bytes, { sourceUrl: url, sha256, fetchedAt }, usage);
  if (!stored && key === recoveryKey) {
    const saved = await recover();
    if (!saved) throw new Error('smsnd: concurrent raw write unavailable');
    return saved;
  }
  issues.push(...downloadedIssues);
  return { key, readings: () => readings, digest: sha256, fetchedAt };
}

const canPublish = `NOT EXISTS (SELECT 1 FROM season_publication
  WHERE end_date > ?1 OR (end_date = ?1 AND (checked_for > ?3 OR (checked_for = ?3 AND (?2 IS NULL OR digest <> ?2)))))`;

export interface SeasonOptions {
  refresh?: boolean;
  usage?: Usage;
  checkedFor?: number;
}

export async function ingestSeason(env: IngestEnv, endDate: string, options: SeasonOptions = {}): Promise<Usage> {
  const { refresh = false, usage = emptyUsage() } = options;
  let checkedFor = options.checkedFor ?? null;
  const target = Date.parse(endDate + 'T00:00:00+09:00');
  const issues: JmaIssue[] = [];
  const {
    results: [previous],
  } = await measureD1(
    usage,
    env.DB.prepare(
      `SELECT end_date,digest,raw_key,checked_for,${issueState('season')} AS partial FROM season_publication WHERE id=1`,
    )
      .bind(target)
      .all<Publication>(),
  );
  if (previous?.partial && previous.end_date === endDate && checkedFor === previous.checked_for) checkedFor = null;
  if (
    previous &&
    (previous.end_date > endDate ||
      (previous.end_date === endDate &&
        ((!refresh && !previous.partial) || (checkedFor !== null && previous.checked_for >= checkedFor))))
  )
    return usage;
  assertRawWrites(env);
  const stations = await activeStations(env.DB, usage);
  const sameDay = previous?.end_date === endDate ? previous : undefined;
  const file = await loadSeason(env, endDate, sameDay, stations, usage, checkedFor, issues);
  if (file.digest === sameDay?.digest) {
    if (sameDay.partial) usage.quarantined = true;
    if (checkedFor === null) return usage;
    const result = await measureD1(
      usage,
      env.DB.prepare(`UPDATE season_publication SET checked_for=?1
      WHERE id=1 AND end_date=?2 AND digest=?3 AND checked_for<?1`)
        .bind(checkedFor, endDate, file.digest)
        .run(),
    );
    if (result.meta.changes) return usage;
  }
  const readings = file.readings();
  usage.files = file.key ? 1 : 0;
  usage.stations = readings.length;
  const rows = JSON.stringify(readings.map((r) => [r.stationId, r.startDate, r.value, r.quality, r.state]));
  const generation = checkedFor === null ? (sameDay?.digest ?? '') : null;
  const slot = checkedFor ?? sameDay?.checked_for ?? 0;
  const publishedAt = Date.now();
  await measureD1(
    usage,
    env.DB.batch([
      env.DB.prepare(`DELETE FROM season_readings WHERE ${canPublish}
      AND station_id NOT IN (SELECT value->>0 FROM json_each(?4))`).bind(endDate, generation, slot, rows),
      env.DB.prepare(`INSERT INTO season_readings (station_id,start_date,snowfall,quality,state)
      SELECT value->>0,value->>1,value->>2,value->>3,value->>4 FROM json_each(?4) WHERE ${canPublish}
      ON CONFLICT(station_id) DO UPDATE SET start_date=excluded.start_date,snowfall=excluded.snowfall,
        quality=excluded.quality,state=excluded.state
      WHERE (start_date,snowfall,quality,state) IS NOT (excluded.start_date,excluded.snowfall,excluded.quality,excluded.state)`).bind(
        endDate,
        generation,
        slot,
        rows,
      ),
      env.DB.prepare(`INSERT INTO ingest_events (event_at,observed_at,outcome,file_count)
      SELECT ?4,?5,?6,?7 WHERE ${canPublish}`).bind(
        endDate,
        generation,
        slot,
        publishedAt,
        Date.parse(endDate + 'T00:00:00+09:00'),
        file.key ? 'season_published' : 'season_suspended',
        usage.files,
      ),
      ...issueWrites(env.DB, usage, 'season', target, sameDay?.partial ?? null, issues, canPublish, [
        endDate,
        generation,
        slot,
      ]),
      env.DB.prepare(`INSERT INTO season_publication (id,end_date,digest,raw_key,fetched_at,published_at,checked_for)
      SELECT 1,?1,?4,?5,?6,?7,?3 WHERE ${canPublish}
      ON CONFLICT(id) DO UPDATE SET end_date=excluded.end_date,digest=excluded.digest,raw_key=excluded.raw_key,
        fetched_at=excluded.fetched_at,published_at=excluded.published_at,
        checked_for=excluded.checked_for`).bind(
        endDate,
        generation,
        slot,
        file.digest,
        file.key,
        file.fetchedAt,
        publishedAt,
      ),
    ]),
  );
  return usage;
}

export async function scheduledSeason(now: number, env: IngestEnv): Promise<void> {
  const endDate = expectedSeasonDate(now);
  await measureCron('season', async (usage) => {
    usage.target = Date.parse(endDate + 'T00:00:00+09:00');
    await recordingFailure(
      usage,
      () => ingestSeason(env, endDate, { refresh: true, usage, checkedFor: Math.floor(now / HOUR) * HOUR }),
      (detail) =>
        measureD1(
          usage,
          env.DB.prepare(`INSERT INTO ingest_events (event_at,observed_at,outcome,file_count,detail)
        VALUES (?,?,'season_failed',?,?)`)
            .bind(Date.now(), usage.target, usage.files, detail)
            .run(),
        ),
    );
  });
}
