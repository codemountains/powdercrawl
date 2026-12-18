import type { Env } from './env';
import { runScheduled } from './ingest';
import type { createMcpApp } from './mcp';
import { logError, logRequest, rowsReadBy, type Surface } from './observability';
import { chargeReads, checkBudgets, clientKey, tooManyRequests } from './rate-limit';
import { createWebApp } from './web';
import { forgetRevision } from './web/cache';
import { errorResponse } from './web/respond';
import { routeName } from './web/route-name';

const web = createWebApp();
// The MCP SDK builds its zod schemas when it loads. Loading it on the first /mcp request keeps
// that work out of the startup of isolates that serve only Web pages and Cron triggers.
let mcp: Promise<ReturnType<typeof createMcpApp>> | undefined;
// Requests this isolate has served, so logs can tell the first one from later ones.
let requests = 0;

export default {
  async fetch(request, env, ctx) {
    const startedAt = Date.now();
    const isolateFirst = requests++ === 0;
    const pathname = new URL(request.url).pathname;
    const isMcp = pathname === '/mcp';
    const mcpColdStart = isMcp ? !mcp : undefined;
    const key = clientKey(request.headers.get('CF-Connecting-IP')) ?? (isMcp ? 'mcp:unknown' : undefined);
    const limit = key ? await checkBudgets(env, key) : undefined;
    let surface: Surface = isMcp ? 'mcp' : 'web';
    let response: Response;
    if (limit === 'requests' || limit === 'reads') {
      surface = 'limit';
      response = isMcp ? tooManyRequests() : await errorResponse(request, 429);
    } else {
      if (isMcp) {
        mcp ??= import('./mcp').then((module) => module.createMcpApp());
        response = await (await mcp).fetch(request, env, ctx);
      } else {
        response = await web.fetch(request, env, ctx);
      }
      // Both apps finish their queries before they return, as the summary line below relies on.
      const charge = key && chargeReads(env, key, rowsReadBy(request));
      if (charge) ctx.waitUntil(charge.catch((error: unknown) => logError('limit', error, ctx)));
    }
    const route = isMcp ? '/mcp' : routeName(pathname);
    logRequest({ surface, route, request, status: response.status, startedAt, isolateFirst, mcpColdStart, limit }, ctx);
    return response;
  },
  async scheduled({ cron, scheduledTime }, env) {
    try {
      await runScheduled(cron, scheduledTime, env);
    } finally {
      // This isolate serves what it may have just published at once; others within the reuse time.
      forgetRevision(env);
    }
  },
} satisfies ExportedHandler<Env>;
