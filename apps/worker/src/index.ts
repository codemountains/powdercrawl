import type { Env } from './env';
import { runScheduled } from './ingest';
import { createMcpApp } from './mcp';
import { createWebApp } from './web';

const mcp = createMcpApp();
const web = createWebApp();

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
    if (isMcp) return mcp.fetch(request, env, ctx);
    return web.fetch(request, env, ctx);
  },
  async scheduled({ cron, scheduledTime }, env) {
    await runScheduled(cron, scheduledTime, env);
  },
} satisfies ExportedHandler<Env>;
