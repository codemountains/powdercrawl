// Exercise the built Worker with isolated, in-memory D1/R2. No remote bindings.
import { readFile, readdir } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery as splitSql } from "wrangler";

export async function localWorker(outboundService) {
  const config = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  const runtime = new Miniflare(convertV4MiniflareOptions({
    scriptPath: "dist/index.js", modules: true, compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags, bindings: config.vars,
    d1Databases: ["DB"], r2Buckets: ["RAW"],
    ratelimits: Object.fromEntries(config.ratelimits.map(({ name, ...options }) => [name, options])),
    versionMetadata: "WORKER_VERSION", outboundService,
  }));
  try {
    const db = await runtime.getD1Database("DB");
    for (const name of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) {
      const sql = await readFile("migrations/" + name, "utf8");
      await db.batch(splitSql(sql).map(statement => db.prepare(statement)));
    }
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
