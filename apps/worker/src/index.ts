import type { Env } from './env';
import { refreshUpdates } from './forecast/updates';
import { runScheduled } from './ingest';
import type { createMcpApp } from './mcp';
import { logError, logRequest, requestRecord, rowsReadBy, type Surface } from './observability';
import { chargeReads, checkBudgets, clientKey, limitPeriodSeconds, tooManyRequests } from './rate-limit';
import { createWebApp } from './web';
import { forgetRevision, prefetchRevision } from './web/cache';
import { snowCoverApi, weatherMapApi } from './web/model';
import { errorResponse } from './web/respond';
import { routeName } from './web/route-name';

const web = createWebApp();
// The MCP SDK builds its zod schemas when it loads. Loading it on the first /mcp request keeps
// that work out of the startup of isolates that serve only Web pages and Cron triggers.
let mcp: Promise<ReturnType<typeof createMcpApp>> | undefined;
let requests = 0;

export default {
  async fetch(request, env, ctx) {
    const startedAt = Date.now();
    const isolateFirst = requests++ === 0;
    const pathname = new URL(request.url).pathname;
    const isMcp = pathname === '/mcp';
    const mcpColdStart = isMcp ? !mcp : undefined;
    const key = clientKey(request.headers.get('CF-Connecting-IP')) ?? (isMcp ? 'mcp:unknown' : undefined);
    const isMapAsset =
      (pathname.startsWith(snowCoverApi + '/') && pathname.endsWith('.png')) ||
      pathname.startsWith(weatherMapApi + '/');
    const limit = key ? await checkBudgets(env, key, isMapAsset) : undefined;
    let surface: Surface = isMcp ? 'mcp' : 'web';
    let response: Response;
    if (limit && limit !== 'reads-shadow') {
      surface = 'limit';
      if (
        pathname === snowCoverApi ||
        pathname.startsWith(snowCoverApi + '/') ||
        pathname === weatherMapApi ||
        pathname.startsWith(weatherMapApi + '/')
      ) {
        response = Response.json(
          { error: 'Too many requests.' },
          {
            status: 429,
            headers: {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Expose-Headers': 'Retry-After',
              'Cache-Control': 'no-store',
              'Retry-After': String(limitPeriodSeconds),
            },
          },
        );
      } else response = isMcp ? tooManyRequests() : await errorResponse(env, request, 429);
    } else {
      if (isMcp) {
        // Loading the MCP app takes tens of milliseconds of CPU. A tool call then reads the
        // publication revision for its cache key, so start that read first and let the two overlap.
        if (!mcp && request.method === 'POST' && typeof caches !== 'undefined') {
          const reader = { rowsRead: 0 };
          requestRecord(request).readers.push(reader);
          prefetchRevision(env, request, Date.now(), reader, ctx);
        }
        mcp ??= import('./mcp').then((module) => module.createMcpApp());
        response = await (await mcp).fetch(request, env, ctx);
      } else {
        response = await web.fetch(request, env, ctx);
      }
      const charge = key && chargeReads(env, key, rowsReadBy(request));
      if (charge) ctx.waitUntil(charge.catch((error: unknown) => logError('limit', error, ctx)));
    }
    const route = isMcp ? '/mcp' : routeName(pathname);
    logRequest({ surface, route, request, status: response.status, startedAt, isolateFirst, mcpColdStart, limit }, ctx);
    return response;
  },
  async scheduled({ cron, scheduledTime }, env, ctx) {
    // Reuse the quarter-hour ticks of the existing five-minute schedule. Metadata has no coordinates.
    if (
      env.FORECAST_ENABLED === 'true' &&
      cron === '1-56/5 * * * *' &&
      new Date(scheduledTime).getUTCMinutes() % 15 === 1
    ) {
      ctx.waitUntil(
        refreshUpdates(env.FORECAST_CACHE, Date.now()).catch(() => {
          console.warn(JSON.stringify({ operation: 'forecast.metadata_error' }));
        }),
      );
    }
    try {
      await runScheduled(cron, scheduledTime, env);
    } finally {
      forgetRevision(env);
    }
  },
} satisfies ExportedHandler<Env>;
