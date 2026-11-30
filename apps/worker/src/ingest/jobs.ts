import { DAY, HOUR, jstDayStart } from "@powdercrawl/snow-data/jma/source";
import { retainedAfter } from "@powdercrawl/snow-data/query/hourly-time";
import { scheduledHourlySnowfall } from "./hourly-snowfall";
import { ingestHour, type IngestEnv } from "./store";
import { measureCron, measureD1, type CronUsage, type Usage } from "./usage";

const MINUTE = HOUR / 60;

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
    env.DB.prepare("DELETE FROM observations WHERE observed_at <= ?").bind(retainedAfter(now)),
    env.DB.prepare("DELETE FROM ingest_hours WHERE observed_at <= ?").bind(retainedAfter(now)),
    env.DB.prepare("DELETE FROM hourly_snowfall WHERE observed_at <= ?").bind(retainedAfter(now)),
    env.DB.prepare("DELETE FROM hourly_snowfall_ingests WHERE observed_at <= ?").bind(retainedAfter(now)),
    env.DB.prepare("DELETE FROM daily_observations WHERE day < ?").bind(jstDayStart(now) - 30 * DAY),
    env.DB.prepare("DELETE FROM daily_ingests WHERE day < ?").bind(jstDayStart(now) - 30 * DAY),
    env.DB.prepare("DELETE FROM daily_staging WHERE checked_for < ?").bind(jstDayStart(now) - 7 * DAY),
    env.DB.prepare("DELETE FROM ingest_events WHERE event_at <= ?").bind(now - 7 * DAY),
    env.DB.prepare("DELETE FROM ingest_failures WHERE observed_at < ?").bind(horizon),
  ];
  await measureD1(usage, env.DB.batch(statements));
}

async function backfillTarget(env: IngestEnv, now: number, usage: Usage) {
  // The previous hour is already served by the primary and its 00/05/10 retry schedule.
  const latest = Math.floor(now / HOUR) * HOUR - HOUR;
  const oldest = Math.ceil((now - DAY) / HOUR) * HOUR;
  const { results: [row] } = await measureD1(usage, env.DB.prepare(`WITH RECURSIVE hours(t) AS (
    SELECT ?1 UNION ALL SELECT t + ?2 FROM hours WHERE t < ?3
  ) SELECT t FROM hours
    LEFT JOIN ingest_hours ON ingest_hours.observed_at = t
    LEFT JOIN ingest_failures f ON f.observed_at = t
    WHERE ingest_hours.observed_at IS NULL AND (f.observed_at IS NULL OR f.last_attempt_at <= ?4)
    ORDER BY t LIMIT 1`).bind(oldest, HOUR, latest, now - HOUR).all<{ t: number }>());
  return row?.t;
}

export function scheduledIngestion(cron: string, now: number, env: IngestEnv): Promise<void> {
  if (cron === "7,20,27,30,40,47,50,54 * * * *" && [7, 27, 47, 54].includes(new Date(now).getUTCMinutes())) {
    return scheduledHourlySnowfall(now, env.DB);
  }
  return measureCron("hourly", usage => runIngestion(cron, now, env, usage));
}

async function runIngestion(cron: string, now: number, env: IngestEnv, usage: CronUsage) {
  const currentHour = Math.floor(now / HOUR) * HOUR;
  const minute = Math.floor((now - currentHour) / MINUTE);
  let refresh = false;
  try {
    switch (cron) {
      case "17 18 * * *":
        usage.operation = "expire";
        await expire(env, now, usage);
        return;
      // Cloudflare can deliver the previous triggers while the combined schedule propagates.
      case "55 * * * *":
      case "0,5,10 * * * *":
      case "0,5,10,55 * * * *": {
        if (minute === 55) {
          usage.target = currentHour;
          refresh = true;
          break;
        }
        usage.operation = "retry";
        usage.target = currentHour - HOUR;
        // A Worker killed before recording an error also leaves an unpublished hour.
        const { results: [due] } = await measureD1(usage, env.DB.prepare(`SELECT 1
          WHERE NOT EXISTS (SELECT 1 FROM ingest_hours WHERE observed_at = ?1)
            AND NOT EXISTS (SELECT 1 FROM ingest_failures WHERE observed_at = ?1
              AND (attempts >= 4 OR last_attempt_at > ?2 OR expired = 1))`)
          .bind(usage.target, now - 5 * MINUTE).all());
        if (!due) return;
        break;
      }
      case "20,30,40,50 * * * *":
      case "7,20,27,30,40,47,50,54 * * * *":
        usage.operation = "backfill";
        usage.target = await backfillTarget(env, now, usage);
        if (usage.target === undefined) {
          if (minute !== 20 && minute !== 50) return;
          usage.operation = "correction";
          refresh = true;
          usage.target = currentHour - (minute === 20 ? 1 : 23) * HOUR;
          const { results: published } = await measureD1(usage, env.DB.prepare("SELECT 1 FROM ingest_hours WHERE observed_at = ?")
            .bind(usage.target).all());
          if (!published.length) return;
        }
        break;
      default:
        throw new Error(`unknown ingest cron: ${cron}`);
    }
    await ingestHour(env, usage.target, refresh, usage);
  } catch (error) {
    const { target } = usage;
    const message = error instanceof Error ? error.message : String(error);
    if (target !== undefined) {
      try {
        const detail = message.slice(0, 500);
        const failure = env.DB.prepare(`INSERT INTO ingest_failures
          (observed_at, attempts, last_attempt_at, last_error) VALUES (?, 1, ?, ?)
          ON CONFLICT(observed_at) DO UPDATE SET attempts = attempts + 1,
            last_attempt_at = excluded.last_attempt_at, last_error = excluded.last_error
          WHERE last_attempt_at < excluded.last_attempt_at`).bind(target, now, detail);
        const event = env.DB.prepare(`INSERT INTO ingest_events(event_at, observed_at, outcome, file_count, detail)
          VALUES (?, ?, 'failed', ?, ?)`).bind(Date.now(), target, usage.files, detail);
        await measureD1(usage, env.DB.batch([failure, event]));
      } catch {
        // Even when D1 cannot record the failure, surface the error that interrupted this job.
        usage.usageComplete = false;
      }
    }
    throw error;
  }
}
