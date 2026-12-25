import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { applyMigrations } from './migrations.mjs';

export async function localWorker(
  outboundService,
  assetsDirectory,
  { now, upstream, forecastEnabled, avalanche } = {},
) {
  const root = new URL('../../', import.meta.url);
  const config = JSON.parse(await readFile(new URL('wrangler.jsonc', root), 'utf8'));
  const heartbeat = JSON.parse(await readFile(new URL('apps/heartbeat/wrangler.jsonc', root), 'utf8'));

  // Exercise the built service binding with the same replay time and outbound fixtures in both Workers.
  async function bundle(scriptPath, manifest) {
    const options = {
      name: manifest.name,
      scriptPath,
      modules: true,
      compatibilityDate: manifest.compatibility_date,
      compatibilityFlags: manifest.compatibility_flags,
      kvNamespaces: manifest.kv_namespaces.map(({ binding }) => binding),
      outboundService: outboundService ?? (() => new Response(null, { status: 502 })),
    };
    if (now === undefined) return options;
    return {
      ...options,
      script:
        `{
      const realNow = Date.now;
      let started;
      Date.now = () => {
        const time = realNow();
        started ??= time;
        return ${Number(now)} + (time - started);
      };
    }\n` + (await readFile(new URL(scriptPath, root), 'utf8')),
    };
  }

  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      rootPath: fileURLToPath(root),
      upstream,
      workers: [
        {
          ...(await bundle('dist/index.js', config)),
          bindings: {
            ...config.vars,
            ...(forecastEnabled !== undefined && { FORECAST_ENABLED: String(forecastEnabled) }),
            ...(avalanche && {
              AVALANCHE_WEB_ENABLED: 'true',
              AVALANCHE_APP_ENABLED: 'true',
              AVALANCHE_REGION_CODES: avalanche.regionCodes,
            }),
          },
          d1Databases: ['DB'],
          r2Buckets: ['RAW'],
          serviceBindings: Object.fromEntries(config.services.map(({ service, binding }) => [binding, service])),
          analyticsEngineDatasets: Object.fromEntries(
            config.analytics_engine_datasets.map(({ binding, dataset }) => [binding, { dataset }]),
          ),
          ratelimits: Object.fromEntries(config.ratelimits.map(({ name, ...options }) => [name, options])),
          versionMetadata: 'WORKER_VERSION',
          ...(assetsDirectory && { assets: { directory: assetsDirectory, routerConfig: { has_user_worker: true } } }),
        },
        {
          ...(await bundle('apps/heartbeat/dist/index.js', heartbeat)),
          ...(avalanche && { bindings: avalanche.endpoints }),
        },
      ],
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
