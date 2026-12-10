import type { Env } from './env';
import { runScheduled } from './ingest';
import type { createMcpApp } from './mcp';
import { createWebApp } from './web';

const web = createWebApp();
// The MCP SDK builds its zod schemas when it loads. Loading it on the first /mcp request keeps
// that work out of the startup of isolates that serve only Web pages and Cron triggers.
let mcp: Promise<ReturnType<typeof createMcpApp>> | undefined;

export default {
  async fetch(request, env, ctx) {
    const isMcp = new URL(request.url).pathname === '/mcp';
    const key = request.headers.get('CF-Connecting-IP') || (isMcp ? 'mcp:unknown' : '');
    if (key && !(await env.REQUEST_LIMIT.limit({ key })).success) {
      return new Response('Too many requests', {
        status: 429,
        headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' },
      });
    }
    if (isMcp) {
      mcp ??= import('./mcp').then((module) => module.createMcpApp());
      return (await mcp).fetch(request, env, ctx);
    }
    return web.fetch(request, env, ctx);
  },
  async scheduled({ cron, scheduledTime }, env) {
    await runScheduled(cron, scheduledTime, env);
  },
} satisfies ExportedHandler<Env>;
