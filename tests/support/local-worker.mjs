// Exercise the built Worker with isolated, in-memory D1/R2. No remote bindings.
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_readConfig as readConfig } from "wrangler";
import { applyMigrations } from "./migrations.mjs";

export async function localWorker(outboundService) {
  const root = new URL("../../", import.meta.url);
  const config = readConfig({ config: fileURLToPath(new URL("wrangler.jsonc", root)), env: "production" });
  const runtime = new Miniflare(convertV4MiniflareOptions({
    rootPath: fileURLToPath(root), scriptPath: "dist/index.js",
    modules: true, compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags, bindings: config.vars,
    d1Databases: ["DB"], r2Buckets: ["RAW"],
    ratelimits: Object.fromEntries(config.ratelimits.map(({ name, ...options }) => [name, options])),
    versionMetadata: "WORKER_VERSION", outboundService,
  }));
  try {
    const db = await runtime.getD1Database("DB");
    await applyMigrations(db);
    const worker = await runtime.getWorker();
    const scheduled = async (cron, time) => {
      const { outcome } = await worker.scheduled({ cron, scheduledTime: new Date(time) });
      if (outcome !== "ok") throw new Error(`Cron ${cron} failed at ${new Date(time).toISOString()}: ${outcome}`);
    };
    return { runtime, db, scheduled };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
