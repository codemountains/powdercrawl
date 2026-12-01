import type { Env } from "./env";
import { refreshStations } from "./ingest/station-master";
import { scheduledIngestion } from "./ingest/jobs";
import { scheduledDaily } from "./ingest/daily";
import { scheduledSeason } from "./ingest/season";
import { serveMcp } from "./mcp/mcp";
import { createWebApp } from "./web";

const web = createWebApp();

export default {
  async fetch(request, env, ctx) {
    const isMcp = new URL(request.url).pathname === "/mcp";
    const key = request.headers.get("CF-Connecting-IP") || (isMcp ? "mcp:unknown" : "");
    if (key && !(await env.REQUEST_LIMIT.limit({ key })).success) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
    }
    if (isMcp) return serveMcp(request, env, ctx, key);
    return web.fetch(request, env, ctx);
  },
  async scheduled(event, env) {
    const { cron, scheduledTime } = event;
    if (cron === "32 18 * * SUN") {
      await refreshStations(env.DB);
      return;
    }
    if (cron === "15,25,35,45 0-3,20-23 * * *") {
      // UTC 20:xx is 05:xx JST. The next seven hours each check one completed JST day.
      if (new Date(scheduledTime).getUTCHours() === 20) await scheduledSeason(scheduledTime, env);
      else await scheduledDaily(scheduledTime, env);
      return;
    }
    await scheduledIngestion(cron, scheduledTime, env);
  },
} satisfies ExportedHandler<Env>;
