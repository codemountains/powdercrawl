import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { upperAirStations } from '@powdercrawl/snow-data/stations/upper-air';
import { assertRawWrites, type IngestEnv } from '../shared/raw';
import { type CronUsage, measureCron, measureD1, type Usage } from '../shared/usage';
import { type Cache, CacheError, type Candidate, listCache } from './cache';
import { type Job, publish, Quarantine } from './publish';

const minute = 60_000;
const cycle = 12 * HOUR;
const limit = 4;

async function expire(db: D1Database, now: number, usage: CronUsage) {
  await measureD1(
    usage,
    db.batch([
      db.prepare('DELETE FROM upper_air_current WHERE reference_at<=?').bind(now - 7 * DAY),
      db.prepare('DELETE FROM upper_air_reports WHERE reference_at<=?').bind(now - 7 * DAY),
      db.prepare('DELETE FROM upper_air_ingests WHERE reference_at<=?').bind(now - 14 * DAY),
    ]),
  );
}

export async function enqueue(db: D1Database, items: Candidate[], now: number, usage: Usage) {
  const earliest = items.reduce((value, item) => Math.min(value, item.referenceAt), Math.floor(now / cycle) * cycle);
  await measureD1(
    usage,
    db
      .prepare(`INSERT INTO upper_air_start(id,first_reference) VALUES (1,?)
    ON CONFLICT(id) DO UPDATE SET first_reference=excluded.first_reference WHERE excluded.first_reference<first_reference`)
      .bind(earliest)
      .run(),
  );
  // The gateway filename is common to both caches. After a switch, skip
  // already processed copies only when their object validators agree too.
  for (let i = 0; i < items.length; i += 80) {
    await measureD1(
      usage,
      db
        .prepare(`INSERT INTO upper_air_ingests
      (cache,source_url,etag,size,cache_modified_at,reference_at,wmo_id,bulletin,bbb,detected_at)
      SELECT value->>'cache',value->>'sourceUrl',value->>'etag',value->>'size',value->>'modifiedAt',value->>'referenceAt',
        value->>'wmoId',value->>'bulletin',value->>'bbb',? FROM json_each(?) f
      WHERE NOT EXISTS (SELECT 1 FROM upper_air_ingests i
        WHERE i.reference_at=f.value->>'referenceAt' AND i.wmo_id=f.value->>'wmoId'
          AND i.cache<>f.value->>'cache' AND i.state='processed'
          AND i.etag=f.value->>'etag' AND i.size=f.value->>'size'
          AND substr(i.source_url,instr(i.source_url,'/A_'))=substr(f.value->>'sourceUrl',instr(f.value->>'sourceUrl','/A_')))
      ON CONFLICT(source_url,etag,size,cache_modified_at) DO NOTHING`)
        .bind(Date.now(), JSON.stringify(items.slice(i, i + 80)))
        .run(),
    );
  }
}

async function pending(db: D1Database, now: number, usage: CronUsage) {
  // Retain slots for both the oldest in danger of expiry and fresh arrivals.
  const { results } = await measureD1(
    usage,
    db
      .prepare(`WITH due AS (
    SELECT i.id,i.cache,source_url sourceUrl,etag,size,cache_modified_at modifiedAt,reference_at referenceAt,
      wmo_id wmoId,bulletin,bbb,raw_key rawKey,sha256,attempts,detected_at detectedAt,
      row_number() OVER (ORDER BY cache_modified_at,id) oldest
    FROM upper_air_ingests i LEFT JOIN upper_air_cache_state s ON s.cache=i.cache
    WHERE i.state IN ('pending','failed') AND i.retry_at<=?1 AND i.reference_at>?2
      AND (s.retry_at IS NULL OR s.retry_at<=?1 OR i.raw_key IS NOT NULL)
    ) SELECT * FROM due ORDER BY (oldest<=2 AND modifiedAt<=?3) DESC,referenceAt DESC,
       (rawKey IS NOT NULL) DESC,modifiedAt,id LIMIT ?4`)
      .bind(now, now - 7 * DAY, now - 20 * HOUR, limit)
      .all<Job>(),
  );
  return results;
}

function delay(error: unknown, failures: number, now: number) {
  const header = error instanceof CacheError ? error.retryAfter : null;
  const requested = header ? (/^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now) : 0;
  return Math.max(5 * minute * 2 ** Math.min(failures, 5), Number.isFinite(requested) ? requested : 0);
}

export function isCacheFailure(error: unknown) {
  return error instanceof CacheError || (error instanceof Error && error.name === 'TimeoutError');
}

export async function cacheCooldowns(db: D1Database, now: number, usage: Usage) {
  const { results: states } = await measureD1(
    usage,
    db
      .prepare('SELECT cache,failures,retry_at FROM upper_air_cache_state')
      .all<{ cache: Cache; failures: number; retry_at: number }>(),
  );
  const blocked = new Map(states.filter((s) => s.retry_at > now).map((s) => [s.cache, s.retry_at]));
  async function coolDown(cache: Cache, error: unknown, failedAt = now) {
    const failures = states.find((s) => s.cache === cache)?.failures ?? 0;
    const retryAt = failedAt + delay(error, failures, failedAt);
    blocked.set(cache, retryAt);
    await measureD1(
      usage,
      db
        .prepare(`INSERT INTO upper_air_cache_state(cache,failures,retry_at) VALUES (?,1,?)
      ON CONFLICT(cache) DO UPDATE SET failures=failures+1,retry_at=max(retry_at,excluded.retry_at)`)
        .bind(cache, retryAt)
        .run(),
    );
    console.warn(JSON.stringify({ operation: 'upper_air.cache', cache, error: String(error) }));
  }
  return { states, blocked, coolDown };
}

export async function recordFailure(db: D1Database, item: Job, error: unknown, now: number, usage: Usage) {
  const state =
    error instanceof Quarantine
      ? 'quarantined'
      : !item.rawKey && now - item.modifiedAt >= DAY && String(error).includes('HTTP 404')
        ? 'expired'
        : 'failed';
  await measureD1(
    usage,
    db
      .prepare(`UPDATE upper_air_ingests SET state=?,attempts=attempts+1,last_error=?,retry_at=?
        WHERE id=? AND state IN ('pending','failed')`)
      .bind(state, String(error).slice(0, 400), now + delay(error, item.attempts, now), item.id)
      .run(),
  );
  console.warn(JSON.stringify({ operation: 'upper_air.object', state, id: item.id, error: String(error) }));
}

const filename = (url: string) => url.slice(url.lastIndexOf('/') + 1);

// Include retries due before the next listing. Off-peak, object retries
// continue every five minutes between half-hourly listings. Stop extra
// scans after the cache's minimum 24-hour retention period.
async function mirrorRetries(db: D1Database, now: number, active: boolean, usage: CronUsage) {
  const nextPoll = now + (active ? 5 : 30) * minute;
  const { results } = await measureD1(
    usage,
    db
      .prepare(`SELECT source_url FROM upper_air_ingests i
      WHERE i.state='failed' AND i.cache='jp' AND i.raw_key IS NULL
        AND i.retry_at>=? AND i.retry_at<? AND i.cache_modified_at>? AND i.reference_at>?
        AND NOT EXISTS (SELECT 1 FROM upper_air_ingests m WHERE m.wmo_id=i.wmo_id
          AND m.reference_at=i.reference_at AND m.cache='uk_us' AND m.state='processed'
          AND substr(m.source_url,instr(m.source_url,'/A_'))=substr(i.source_url,instr(i.source_url,'/A_')))`)
      .bind(now, nextPoll, now - DAY, now - 7 * DAY)
      .all<{ source_url: string }>(),
  );
  return new Set(results.map((row) => filename(row.source_url)));
}

// Count selected reports rather than files: IUKC and IUSC can represent
// the same station, and the final report may still lack a standard level.
async function measureCoverage(db: D1Database, now: number, ref: number, jobs: Job[], usage: CronUsage) {
  const references = [...new Set([ref, ...jobs.map((job) => job.referenceAt)])];
  const { results } = await measureD1(
    usage,
    db
      .prepare(`WITH cycles AS (SELECT value AS reference_at FROM json_each(?1))
    SELECT cycles.reference_at AS referenceAt, count(DISTINCT c.wmo_id) AS receivedStations,
      count(l.pressure_hpa) AS reportedLevels, count(l.temperature_centi_k) AS temperatureLevels,
      (SELECT count(*) FROM upper_air_ingests WHERE state IN ('pending','failed') AND reference_at>?2) AS backlog
    FROM cycles LEFT JOIN upper_air_current c ON c.reference_at=cycles.reference_at
    LEFT JOIN upper_air_levels l ON l.report_id=c.report_id
    GROUP BY cycles.reference_at`)
      .bind(JSON.stringify(references), now - 7 * DAY)
      .all<{
        referenceAt: number;
        receivedStations: number;
        reportedLevels: number;
        temperatureLevels: number;
        backlog: number;
      }>(),
  );
  for (const row of results) {
    console.log(JSON.stringify({ operation: 'upper_air.coverage', ...row }));
    if (row.referenceAt === ref && now - ref === 3 * HOUR + minute && !row.receivedStations)
      console.warn(JSON.stringify({ operation: 'upper_air.no_reports', referenceAt: ref }));
  }
}

async function collect(now: number, env: IngestEnv, usage: CronUsage) {
  assertRawWrites(env);
  const db = env.DB;
  const ref = Math.floor(now / cycle) * cycle;
  usage.target = ref;
  const active = now - ref < 3 * HOUR;
  const halfHourly = new Date(now).getUTCMinutes() % 30 === 1;
  const shouldList = active || halfHourly;
  // Between polls, pending already accounts for retry deadlines and cache cooldowns.
  // On polling ticks, select work only after the new objects have been queued.
  const queued = shouldList ? undefined : await pending(db, now, usage);
  if (queued?.length === 0) return;

  const { states, blocked, coolDown } = await cacheCooldowns(db, now, usage);
  const available = new Set<Cache>();
  let listingFailed = false;
  async function list(cache: Cache) {
    if (blocked.has(cache)) return;
    try {
      const files = await listCache(cache, now, usage);
      available.add(cache);
      return files;
    } catch (error) {
      await coolDown(cache, error);
    }
  }
  if (shouldList) {
    if (now % cycle === minute) await expire(db, now, usage);
    const primary = await list('jp');
    // After two hours, check the mirror for missing final soundings. Both
    // caches carry the same gateway filename under different prefixes.
    let objects = primary;
    const recent = primary?.filter((i) => i.referenceAt === ref && i.bulletin.startsWith('IUSC'));
    const checkCoverage =
      halfHourly && now - ref >= 2 * HOUR && new Set(recent?.map((i) => i.wmoId)).size < upperAirStations.length;
    const retries = primary ? await mirrorRetries(db, now, active, usage) : new Set<string>();
    if (!primary || retries.size || checkCoverage) {
      const secondary = await list('uk_us');
      if (secondary) {
        // A failed GET only justifies fetching that file. A primary outage
        // or the regular coverage check can also discover unrelated files.
        const known = new Set(primary?.map((i) => filename(i.sourceUrl)));
        const extra = secondary.filter((i) => {
          const name = filename(i.sourceUrl);
          return !primary || retries.has(name) || (checkCoverage && !known.has(name));
        });
        objects = [...(primary ?? []), ...extra];
      }
    }
    if (objects) {
      await enqueue(db, objects, now, usage);
      await measureD1(
        usage,
        db.prepare('DELETE FROM upper_air_listing_failures WHERE reference_at <= ?').bind(ref).run(),
      );
      console.log(
        JSON.stringify({
          operation: 'upper_air.list',
          referenceAt: ref,
          items: objects.length,
          detectedStations: new Set(objects.filter((o) => o.referenceAt === ref).map((o) => o.wmoId)).size,
        }),
      );
    } else {
      listingFailed = true;
      await measureD1(
        usage,
        db.prepare('INSERT OR IGNORE INTO upper_air_listing_failures(reference_at) VALUES (?)').bind(ref).run(),
      );
    }
  }

  const jobs = queued ?? (await pending(db, now, usage));
  for (const item of jobs) {
    const retryAt = blocked.get(item.cache);
    if (retryAt !== undefined && !item.rawKey) continue;
    try {
      if (await publish(env, item, usage, retryAt === undefined)) usage.files++;
      else if (retryAt !== undefined) {
        // The ledger key can precede the R2 PUT. Keep it for recovery, but
        // let mirror downloads use the next slots until this cache reopens.
        await measureD1(
          usage,
          db
            .prepare(`UPDATE upper_air_ingests SET retry_at=max(retry_at,?)
            WHERE id=? AND state IN ('pending','failed')`)
            .bind(retryAt, item.id)
            .run(),
        );
      }
    } catch (error) {
      if (isCacheFailure(error)) await coolDown(item.cache, error);
      await recordFailure(db, item, error, now, usage);
    }
  }
  await measureCoverage(db, now, ref, jobs, usage);
  for (const state of states) {
    if (!blocked.has(state.cache) && available.has(state.cache))
      await measureD1(
        usage,
        db.prepare('DELETE FROM upper_air_cache_state WHERE cache=? AND retry_at<=?').bind(state.cache, now).run(),
      );
  }
  if (listingFailed) throw new Error('No WIS2 cache available');
}

export function scheduledUpperAir(scheduledTime: number, env: IngestEnv) {
  return measureCron('upper_air', (usage) => collect(scheduledTime, env, usage));
}
