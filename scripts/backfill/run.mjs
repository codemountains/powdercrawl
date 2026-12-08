import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { DAY, JST, jstDayStart, kinds } from '@powdercrawl/snow-data/jma/source';
import { ingestDay } from '../../apps/worker/src/ingest/daily.ts';
import { ingestHour } from '../../apps/worker/src/ingest/hourly/observations.ts';
import { ingestStationMap } from '../../apps/worker/src/ingest/hourly/snowfall.ts';
import { ingestObsdlDay } from '../../apps/worker/src/ingest/obsdl.ts';
import { ingestSeason } from '../../apps/worker/src/ingest/season.ts';
import { sendHeartbeat } from '../../apps/worker/src/ingest/shared/heartbeat.ts';
import { emptyUsage } from '../../apps/worker/src/ingest/shared/usage.ts';
import { planRange } from './range.ts';

export async function runBackfill(env, dataset, targets, onResult, obsdlHeartbeatUrl) {
  const expectedFiles = { hourly: kinds.length, daily: 2, season: 1, obsdl: 1 }[dataset];
  const totals = { completed: 0, skipped: 0, failed: 0 };
  // Only the most recent season total is served. Try the newest date first.
  for (const target of dataset === 'season' ? targets.toReversed() : targets) {
    const stamp = new Date(target + JST).toISOString().slice(0, dataset === 'hourly' ? 16 : 10);
    const usage = emptyUsage();
    const mapUsage = emptyUsage();
    let status;
    let detail;
    try {
      // The oldest slot can expire while the remote session is starting.
      const now = Date.now();
      planRange(dataset, stamp, stamp, now);
      if (dataset === 'hourly') {
        await ingestHour(env, target, { usage });
        await ingestStationMap(env.DB, target, now, mapUsage, true);
      } else if (dataset === 'daily') await ingestDay(env, target, { checkedFor: jstDayStart(now), usage });
      else if (dataset === 'obsdl') {
        await ingestObsdlDay(env, target, usage);
        // A rerun that fills an older gap must not mask a missing daily publication.
        if (usage.published && target === jstDayStart(Date.now()) - DAY) await sendHeartbeat(obsdlHeartbeatUrl);
      } else await ingestSeason(env, stamp, { usage });

      if (usage.fetches === 0 && usage.r2Gets === 0) {
        status = 'skipped';
        detail = dataset === 'season' ? '同日または新しい集計日を保存済み' : 'CSV保存済み';
      } else if (dataset === 'hourly' && usage.fetches === 0 && usage.r2Gets < kinds.length) {
        status = 'completed';
        detail = '公開済みのCSV原本から観測値を復元';
      } else {
        status = 'completed';
        detail = `CSV ${usage.files}件を確認`;
        if (usage.files < expectedFiles) detail += `、季節休止 ${expectedFiles - usage.files}件`;
      }
      if (mapUsage.files) {
        status = 'completed';
        detail += '、アメダス1件を確認';
      }
    } catch (error) {
      status = 'failed';
      detail = error instanceof Error ? error.message : String(error);
    }
    totals[status]++;
    await onResult({ stamp, status, detail });
    if ((usage.fetches || mapUsage.fetches) && targets.length > 1) await delay(1000);
  }
  return totals;
}

async function main() {
  const {
    BACKFILL_ENVIRONMENT: environment,
    BACKFILL_DATASET: dataset,
    BACKFILL_START: start,
    BACKFILL_END: end,
  } = process.env;
  const targets = planRange(dataset, start, end);
  const { openRemotePlatform } = await import('./platform.mjs');
  const platform = await openRemotePlatform(environment);
  try {
    const summary = process.env.GITHUB_STEP_SUMMARY;
    const report = async (message) => {
      // Indent each output line as plain text in the GitHub step summary.
      const line = message.replace(/[\r\n]+/g, ' ');
      console.log(line);
      if (summary) await appendFile(summary, '    ' + line + '\n');
    };
    await report(`${environment} / ${dataset} / ${start} ～ ${end} JST`);
    const totals = await runBackfill(
      platform.env,
      dataset,
      targets,
      ({ stamp, status, detail }) => report(`${stamp} JST  ${status}  ${detail}`),
      process.env.OBSDL_HEARTBEAT_URL,
    );
    await report(`完了 ${totals.completed}、保存済み ${totals.skipped}、失敗 ${totals.failed}`);
    if (totals.failed) process.exitCode = 1;
  } finally {
    await platform.dispose();
  }
}

if (import.meta.main) await main();
