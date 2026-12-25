import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { JST, jstDayStart, kinds } from '@powdercrawl/snow-data/jma/source';
import { ingestDailyPrecipitation, ingestDay } from '../../apps/worker/src/ingest/daily.ts';
import { ingestHour } from '../../apps/worker/src/ingest/hourly/observations.ts';
import { ingestStationMap } from '../../apps/worker/src/ingest/hourly/snowfall.ts';
import { ingestSeason } from '../../apps/worker/src/ingest/season.ts';
import { emptyUsage } from '../../apps/worker/src/ingest/shared/usage.ts';
import { createWis2Backfill } from '../../apps/worker/src/ingest/upper-air/backfill.ts';
import { restoreUpperAir } from '../../apps/worker/src/ingest/upper-air/restore.ts';
import { planRange } from './range.ts';

export async function runBackfill(env, dataset, targets, onResult) {
  const wis2 = dataset === 'upper-air-wis2' ? createWis2Backfill(env) : null;
  const sounding = dataset === 'upper-air' || dataset === 'upper-air-wis2';
  const expectedFiles = { hourly: kinds.length, daily: 2, predaily: 1, season: 1 }[dataset];
  const totals = { completed: 0, skipped: 0, failed: 0 };
  // Only the most recent season total is served. Try the newest date first.
  for (const target of dataset === 'season' ? targets.toReversed() : targets) {
    const stamp = new Date(target + JST)
      .toISOString()
      .slice(0, dataset === 'hourly' || dataset === 'amedas' || sounding ? 16 : 10);
    const usage = emptyUsage();
    let status;
    let detail;
    try {
      const now = Date.now();
      planRange(dataset, stamp, stamp, now);
      if (dataset === 'hourly') await ingestHour(env, target, { usage });
      else if (wis2) detail = await wis2(target, now, usage);
      else if (dataset === 'upper-air') detail = await restoreUpperAir(env, target, usage);
      else if (dataset === 'amedas') await ingestStationMap(env.DB, target, now, usage, true);
      else if (dataset === 'predaily')
        await ingestDailyPrecipitation(env, target, { checkedFor: jstDayStart(now), usage });
      else if (dataset === 'daily') await ingestDay(env, target, { checkedFor: jstDayStart(now), usage });
      else await ingestSeason(env, stamp, { usage });

      // A competing repair may have won the conditional write. Report only
      // quarantine records still active for this dataset after publication.
      const pending =
        usage.quarantined &&
        (await env.DB.prepare(`SELECT 1 FROM jma_issues
        WHERE target=?1 AND (dataset=?2 OR (?2='amedas' AND dataset IN ('weather','snow1h')))
        AND partial=1 AND resolved_at IS NULL LIMIT 1`)
          .bind(target, dataset)
          .first());
      if (pending) {
        status = 'failed';
        detail = '他の観測値は保存済みです。形式異常で隔離した項目があるため、配信元の修正後に再実行してください。';
      } else if (sounding) {
        status = usage.files ? 'completed' : 'skipped';
      } else if (usage.fetches === 0 && usage.r2Gets === 0) {
        status = 'skipped';
        detail = { season: '同日または新しい集計日を保存済み', amedas: 'アメダス保存済み' }[dataset] ?? 'CSV保存済み';
      } else if (dataset === 'hourly' && usage.fetches === 0 && usage.r2Gets < kinds.length) {
        status = 'completed';
        detail = '公開済みのCSV原本から観測値を復元';
      } else if (dataset === 'amedas') {
        status = 'completed';
        detail = 'アメダス1件を確認';
      } else {
        status = 'completed';
        detail = `CSV ${usage.files}件を確認`;
        if (usage.files < expectedFiles) detail += `、季節休止 ${expectedFiles - usage.files}件`;
      }
    } catch (error) {
      status = 'failed';
      detail = error instanceof Error ? error.message : String(error);
    }
    totals[status]++;
    await onResult({ stamp, status, detail });
    if (usage.fetches && targets.length > 1) await delay(1000);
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
    const totals = await runBackfill(platform.env, dataset, targets, ({ stamp, status, detail }) =>
      report(`${stamp} JST  ${status}  ${detail}`),
    );
    await report(`完了 ${totals.completed}、保存済み ${totals.skipped}、失敗 ${totals.failed}`);
    if (totals.failed) process.exitCode = 1;
  } finally {
    await platform.dispose();
  }
}

if (import.meta.main) await main();
