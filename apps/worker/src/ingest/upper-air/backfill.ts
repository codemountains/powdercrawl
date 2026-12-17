import { assertRawWrites, type IngestEnv } from '../shared/raw';
import { measureD1, type Usage } from '../shared/usage';
import { type Cache, CacheError, type Candidate, listCache } from './cache';
import { type Job, publish } from './publish';
import { enqueue, recordFailure } from './schedule';

// Both caches use the same gateway filename under different prefixes.
function identity(item: Candidate) {
  return [item.sourceUrl.slice(item.sourceUrl.lastIndexOf('/')), item.etag, item.size].join(':');
}

type Entry = Job & { state: string; retryAt: number };

async function entries(db: D1Database, referenceAt: number, usage: Usage) {
  const { results } = await measureD1(
    usage,
    db
      .prepare(`SELECT id,cache,source_url sourceUrl,etag,size,cache_modified_at modifiedAt,reference_at referenceAt,
      wmo_id wmoId,bulletin,bbb,raw_key rawKey,sha256,attempts,detected_at detectedAt,state,retry_at retryAt
      FROM upper_air_ingests WHERE reference_at=?`)
      .bind(referenceAt)
      .all<Entry>(),
  );
  return results;
}

export function createWis2Backfill(env: IngestEnv) {
  const db = env.DB;
  // A listing covers all rounds. Keep it local to this workflow invocation.
  const listings = new Map<Cache, Candidate[]>();
  const stopped = new Set<Cache>();

  return async (referenceAt: number, now: number, usage: Usage) => {
    assertRawWrites(env);
    const { results: blocked } = await measureD1(
      usage,
      db.prepare('SELECT cache FROM upper_air_cache_state WHERE retry_at>?').bind(now).all<{ cache: Cache }>(),
    );
    const expected = new Set<string>();
    const missing = new Map<string, string>();
    const done = new Set<string>();
    let listed = false;
    for (const cache of ['jp', 'uk_us'] as const) {
      if (stopped.has(cache) || blocked.some((row) => row.cache === cache)) continue;
      let files = listings.get(cache);
      if (!files) {
        try {
          files = await listCache(cache, now, usage);
          listings.set(cache, files);
        } catch (error) {
          stopped.add(cache);
          console.warn('WIS2 listing failed', cache, String(error));
          continue;
        }
      }
      listed = true;
      const items = files.filter((item) => item.referenceAt === referenceAt && !done.has(identity(item)));
      if (!items.length) continue;
      await enqueue(db, items, now, usage);
      // Include jobs already discovered by Cron, but never drain another round
      // or fetch an obsolete version just because it is still pending.
      const results = await entries(db, referenceAt, usage);
      for (const row of results) if (row.state === 'processed') done.add(identity(row));
      for (const item of items) {
        const key = identity(item);
        expected.add(key);
        if (done.has(key)) continue;
        const job = results.find(
          (row) =>
            row.sourceUrl === item.sourceUrl &&
            row.etag === item.etag &&
            row.size === item.size &&
            row.modifiedAt === item.modifiedAt,
        );
        if (!job || stopped.has(cache) || job.retryAt > now || !['pending', 'failed'].includes(job.state)) {
          missing.set(key, job?.state ?? 'missing ledger entry');
          continue;
        }
        try {
          await publish(env, job, usage, true);
          usage.files++;
          done.add(key);
        } catch (error) {
          await recordFailure(db, job, error, now, usage);
          missing.set(key, String(error));
          if (error instanceof CacheError || (error instanceof Error && error.name === 'TimeoutError'))
            stopped.add(cache);
        }
      }
    }
    if (!listed) throw new Error('No WIS2 cache available');
    if (!expected.size) throw new Error('No WIS2 BUFR for this round');
    // Cron can win the publication race. A successful download alone does
    // not mean that the conditional ledger update committed.
    for (const entry of await entries(db, referenceAt, usage)) {
      if (entry.state === 'processed') expected.delete(identity(entry));
    }
    if (expected.size) {
      const [first] = expected;
      throw new Error(expected.size + ' WIS2 files unresolved: ' + (missing.get(first) ?? 'publication pending'));
    }
    await measureD1(
      usage,
      db.prepare('DELETE FROM upper_air_listing_failures WHERE reference_at=?').bind(referenceAt).run(),
    );
    const count = await db
      .prepare('SELECT count(*) AS stations FROM upper_air_current WHERE reference_at=?')
      .bind(referenceAt)
      .first<number>('stations');
    return `WIS 2.0 高層BUFR処理 ${usage.files}件、公開 ${count}地点`;
  };
}
