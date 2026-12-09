import { isDailyReleaseHour } from '@powdercrawl/snow-data/jma/release-slots';
import { scheduledDaily, scheduledDailyPrecipitation } from './daily';
import { scheduledIngestion } from './hourly/schedule';
import { scheduledObsdlDay } from './obsdl';
import { scheduledSeason } from './season';
import { settleAll } from './shared/failures';
import type { IngestEnv } from './shared/raw';

export async function runScheduled(cron: string, scheduledTime: number, env: IngestEnv) {
  if (cron === '3 18,20 * * *' || cron === '13 18,20 * * *') return scheduledObsdlDay(scheduledTime, env);
  // Cloudflare can deliver either expression while the new triggers propagate.
  if (cron === '15,25,35,45 0-4,10,16,20,22-23 * * *' || cron === '15,25,35,45 0-3,20-23 * * *') {
    const reports = [scheduledDaily(scheduledTime, env), scheduledDailyPrecipitation(scheduledTime, env)];
    if (isDailyReleaseHour(scheduledTime)) reports.push(scheduledSeason(scheduledTime, env));
    await settleAll(reports);
    return;
  }
  await scheduledIngestion(cron, scheduledTime, env);
}
