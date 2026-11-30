import { HOUR } from "@powdercrawl/snow-data/jma/source";
import { count, emptyUsage, ingestHour, type IngestEnv, type Usage } from "./store";

const MINUTE = HOUR / 60;
const DAY = 24 * HOUR;

async function expire(env: IngestEnv, now: number, usage: Usage) {
  // Include hours for which Cron never ran, but don't label pre-service history a failure.
  const horizon = Math.ceil((now - 7 * DAY) / HOUR) * HOUR;
  const before = now - DAY;
  const statements = [
    env.DB.prepare(`WITH RECURSIVE hours(t) AS (
      SELECT max(?1, min(start)) FROM (
        SELECT min(observed_at) AS start FROM ingest_hours
        UNION ALL SELECT min(observed_at) FROM ingest_failures
      )
      UNION ALL SELECT t + ?2 FROM hours WHERE t + ?2 < ?3
    ) INSERT INTO ingest_failures(observed_at, attempts, last_attempt_at, last_error, expired)
      SELECT t, 0, ?4, 'JMA retrieval window elapsed', 1 FROM hours
      WHERE t < ?3 AND NOT EXISTS (SELECT 1 FROM ingest_hours WHERE observed_at = t)
      ON CONFLICT(observed_at) DO UPDATE SET expired = 1 WHERE expired = 0`).bind(horizon, HOUR, before, now),
    env.DB.prepare("DELETE FROM observations WHERE observed_at <= ?").bind(now - 14 * DAY),
    env.DB.prepare("DELETE FROM ingest_hours WHERE observed_at <= ?").bind(now - 14 * DAY),
    env.DB.prepare("DELETE FROM ingest_events WHERE event_at <= ?").bind(now - 7 * DAY),
    env.DB.prepare("DELETE FROM ingest_failures WHERE observed_at < ?").bind(horizon),
  ];
  for (const result of await env.DB.batch(statements)) count(usage, result);
}

async function backfillTarget(env: IngestEnv, now: number, usage: Usage) {
  // The previous hour is already served by the primary and its 00/05/10 retry schedule.
  const latest = Math.floor(now / HOUR) * HOUR - HOUR;
  const oldest = Math.ceil((now - DAY) / HOUR) * HOUR;
  const [row] = count(usage, await env.DB.prepare(`WITH RECURSIVE hours(t) AS (
    SELECT ?1 UNION ALL SELECT t + ?2 FROM hours WHERE t < ?3
  ) SELECT t FROM hours
    LEFT JOIN ingest_hours ON ingest_hours.observed_at = t
    LEFT JOIN ingest_failures f ON f.observed_at = t
    WHERE ingest_hours.observed_at IS NULL AND (f.observed_at IS NULL OR f.last_attempt_at <= ?4)
    ORDER BY t LIMIT 1`).bind(oldest, HOUR, latest, now - HOUR).all<{ t: number }>());
  return row?.t;
}

export async function scheduledIngestion(cron: string, now: number, env: IngestEnv): Promise<void> {
  const started = Date.now();
  const usage = emptyUsage();
  const currentHour = Math.floor(now / HOUR) * HOUR;
  const minute = Math.floor((now - currentHour) / MINUTE);
  let operation = "hourly";
  let target: number | undefined;
  let refresh = false;
  let outcome = "ok";
  try {
    switch (cron) {
      case "17 18 * * *":
        operation = "expire";
        await expire(env, now, usage);
        return;
      case "55 * * * *":
        target = currentHour;
        refresh = true;
        break;
      case "0,5,10 * * * *": {
        operation = "retry";
        target = currentHour - HOUR;
        // A Worker killed before recording an error also leaves an unpublished hour.
        const [due] = count(usage, await env.DB.prepare(`SELECT 1
          WHERE NOT EXISTS (SELECT 1 FROM ingest_hours WHERE observed_at = ?1)
            AND NOT EXISTS (SELECT 1 FROM ingest_failures WHERE observed_at = ?1
              AND (attempts >= 4 OR last_attempt_at > ?2 OR expired = 1))`)
          .bind(target, now - 5 * MINUTE).all());
        if (!due) return;
        break;
      }
      case "20,30,40,50 * * * *":
        operation = "backfill";
        target = await backfillTarget(env, now, usage);
        if (target === undefined) {
          if (minute !== 20 && minute !== 50) return;
          operation = "correction";
          refresh = true;
          target = currentHour - (minute === 20 ? 1 : 23) * HOUR;
          const published = count(usage, await env.DB.prepare("SELECT 1 FROM ingest_hours WHERE observed_at = ?")
            .bind(target).all());
          if (!published.length) return;
        }
        break;
      default:
        throw new Error(`unknown ingest cron: ${cron}`);
    }
    await ingestHour(env, target, refresh, usage);
  } catch (error) {
    outcome = "failed";
    const message = error instanceof Error ? error.message : String(error);
    if (target !== undefined) {
      const detail = message.slice(0, 500);
      const failure = env.DB.prepare(`INSERT INTO ingest_failures
        (observed_at, attempts, last_attempt_at, last_error) VALUES (?, 1, ?, ?)
        ON CONFLICT(observed_at) DO UPDATE SET attempts = attempts + 1,
          last_attempt_at = excluded.last_attempt_at, last_error = excluded.last_error
        WHERE last_attempt_at < excluded.last_attempt_at`).bind(target, now, detail);
      const event = env.DB.prepare(`INSERT INTO ingest_events(event_at, observed_at, outcome, file_count, detail)
        VALUES (?, ?, 'failed', ?, ?)`).bind(Date.now(), target, usage.files, detail);
      for (const result of await env.DB.batch([failure, event])) count(usage, result);
    }
    throw error;
  } finally {
    console.log(JSON.stringify({ operation, target, outcome, elapsedMs: Date.now() - started, ...usage }));
  }
}
