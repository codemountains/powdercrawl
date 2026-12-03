import { DAY, HOUR, jstDayStart } from "@powdercrawl/snow-data/jma/source";
import { dailyHistoryLimitDays } from "@powdercrawl/snow-data/query";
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
    env.DB.prepare("DELETE FROM daily_observations WHERE day < ?").bind(jstDayStart(now) - dailyHistoryLimitDays * DAY),
    env.DB.prepare("DELETE FROM daily_ingests WHERE day < ?").bind(jstDayStart(now) - dailyHistoryLimitDays * DAY),
    env.DB.prepare("DELETE FROM daily_staging WHERE checked_for < ?").bind(jstDayStart(now) - 7 * DAY),
    env.DB.prepare("DELETE FROM ingest_events WHERE event_at <= ?").bind(now - 7 * DAY),
    env.DB.prepare("DELETE FROM ingest_failures WHERE observed_at < ?").bind(horizon),
  ];
  await measureD1(usage, env.DB.batch(statements));
}

async function recoveryTarget(env: IngestEnv, now: number, minute: number, usage: Usage) {
  const latest = Math.floor(now / HOUR) * HOUR - HOUR;
  const oldest = Math.ceil((now - DAY) / HOUR) * HOUR;
  // A gap approaching expiry wins at :20 and :50. A recently failed latest
  // hour gets one additional chance at :20, while other gaps keep their cooldown.
  const { results: [row] } = await measureD1(usage, env.DB.prepare(`WITH RECURSIVE hours(t) AS (
    SELECT ?1 UNION ALL SELECT t + ?2 FROM hours WHERE t < ?3
  ), candidates(t, operation, priority) AS (
    SELECT t, 'backfill', CASE
      WHEN t = ?1 THEN 0
      WHEN ?5 = 20 AND t = ?3 AND f.observed_at IS NOT NULL THEN 1
      ELSE 2 END
    FROM hours LEFT JOIN ingest_failures f ON f.observed_at = t
    WHERE NOT EXISTS (SELECT 1 FROM ingest_hours h WHERE h.observed_at = t)
      AND coalesce(f.expired, 0) = 0
      AND (f.last_attempt_at IS NULL OR f.last_attempt_at <= CASE
        WHEN t = ?1 AND ?5 IN (20, 50) THEN ?6
        WHEN t = ?3 AND ?5 = 20 THEN ?6
        ELSE ?4 END)
    UNION ALL
    SELECT observed_at, 'correction', 3 FROM ingest_hours WHERE ?5 = 20 AND observed_at = ?3
    UNION ALL
    SELECT observed_at, 'final', CASE ?5 WHEN 50 THEN 0 ELSE 3 END FROM ingest_hours
    WHERE ?5 IN (40, 50) AND observed_at = ?1
      AND NOT EXISTS (SELECT 1 FROM hourly_final_checks WHERE observed_at = ?1)
  ) SELECT t, operation FROM candidates ORDER BY priority, t LIMIT 1`)
    .bind(oldest, HOUR, latest, now - HOUR, minute, now - 10 * MINUTE)
    .all<{ t: number; operation: "backfill" | "correction" | "final" }>());
  return row;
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
  let finalCheckAt: number | undefined;
  try {
    switch (cron) {
      case "17 18 * * *":
        usage.operation = "expire";
        await expire(env, now, usage);
        return;
      // Cloudflare can deliver the previous triggers while the combined schedule propagates.
      case "55 * * * *":
      case "0,5,10 * * * *":
      case "0,5,10,55 * * * *":
      case "0,5,10,53,55 * * * *": {
        if (minute === 53 || (minute === 55 && cron !== "0,5,10,53,55 * * * *")) {
          usage.target = currentHour;
          break;
        }
        usage.operation = "retry";
        usage.target = minute === 55 ? currentHour : currentHour - HOUR;
        // Unpublished hours also include jobs killed before recording a failure.
        // Each scheduled slot gets a chance even when :53 and :55 are two minutes apart.
        const { results: [due] } = await measureD1(usage, env.DB.prepare(`SELECT 1
          WHERE NOT EXISTS (SELECT 1 FROM ingest_hours WHERE observed_at = ?1)
            AND NOT EXISTS (SELECT 1 FROM ingest_failures WHERE observed_at = ?1
              AND (last_attempt_at >= ?2 OR expired = 1))`)
          .bind(usage.target, now).all());
        if (!due) return;
        break;
      }
      case "20,30,40,50 * * * *":
      case "7,20,27,30,40,47,50,54 * * * *":
        usage.operation = "backfill";
        const target = await recoveryTarget(env, now, minute, usage);
        if (!target) return;
        usage.target = target.t;
        usage.operation = target.operation === "final" ? "correction" : target.operation;
        refresh = target.operation !== "backfill";
        if (target.operation === "final") finalCheckAt = now;
        break;
      default:
        throw new Error(`unknown ingest cron: ${cron}`);
    }
    // A snow CSV missing during the early probe may still appear at the normal publication time.
    await ingestHour(env, usage.target, refresh, usage, { deferSuspension: minute === 53, finalCheckAt });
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
