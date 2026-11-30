import type { Env } from "./env";
import { refreshStations } from "./ingest/station-master";
import { scheduledIngestion } from "./ingest/jobs";
import { serveMcp } from "./mcp/mcp";
import { createWebApp } from "./web";

const web = createWebApp();

export default {
  async fetch(request, env, ctx) {
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip && !(await env.REQUEST_LIMIT.limit({ key: ip })).success) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
    }
    if (new URL(request.url).pathname === "/mcp") return serveMcp(request, env, ctx);
    return web.fetch(request, env, ctx);
  },
  async scheduled(event, env) {
    if (event.cron === "32 18 * * SUN") {
      await refreshStations(env.DB);
      return;
    }
    await scheduledIngestion(event.cron, event.scheduledTime, env);
  },
} satisfies ExportedHandler<Env>;
