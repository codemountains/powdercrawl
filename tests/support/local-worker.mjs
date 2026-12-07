// Exercise the built Worker with isolated, in-memory D1/R2. No remote bindings.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { applyMigrations } from './migrations.mjs';

export async function localWorker(outboundService, assetsDirectory, { now, upstream } = {}) {
  const root = new URL('../../', import.meta.url);
  const config = JSON.parse(await readFile(new URL('wrangler.jsonc', root), 'utf8'));
  // Keep public HTTP queries in the replay retention window, preserving elapsed-time measurements.
  const replayClock =
    now === undefined
      ? {}
      : {
          script:
            `{
      const realNow = Date.now;
      let started;
      Date.now = () => {
        const time = realNow();
        started ??= time;
        return ${Number(now)} + (time - started);
      };
    }\n` + (await readFile(new URL('dist/index.js', root), 'utf8')),
        };
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      rootPath: fileURLToPath(root),
      scriptPath: 'dist/index.js',
      ...replayClock,
      modules: true,
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      bindings: config.vars,
      d1Databases: ['DB'],
      r2Buckets: ['RAW'],
      analyticsEngineDatasets: Object.fromEntries(
        config.analytics_engine_datasets.map(({ binding, dataset }) => [binding, { dataset }]),
      ),
      ratelimits: Object.fromEntries(config.ratelimits.map(({ name, ...options }) => [name, options])),
      versionMetadata: 'WORKER_VERSION',
      outboundService,
      upstream,
      ...(assetsDirectory && { assets: { directory: assetsDirectory, routerConfig: { has_user_worker: true } } }),
    }),
  );
  try {
    const db = await runtime.getD1Database('DB');
    await applyMigrations(db);
    const worker = await runtime.getWorker();
    const scheduled = async (cron, time) => {
      const { outcome } = await worker.scheduled({ cron, scheduledTime: new Date(time) });
      if (outcome !== 'ok') throw new Error(`Cron ${cron} failed at ${new Date(time).toISOString()}: ${outcome}`);
    };
    return { runtime, db, scheduled };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
