import { isTransientD1Error } from '@powdercrawl/snow-data/d1-errors';
import { SnowData } from '@powdercrawl/snow-data/query';
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { appEnabled, approvedPlace, avalanchePath, webEnabled } from '../avalanche/service';
import type { Env } from '../env';
import { executionContextOf, logError, requestRecord } from '../observability';
import { limitPeriodSeconds } from '../rate-limit';
import { cacheKey, cacheQuery, edgeCacheControl, pageCacheScope } from './cache';
import { apiCatalogPath, ardManifest, ardPaths, discovery, isSitemap, serverCard, serverCardPaths } from './discovery';
import { conditional } from './http';
import {
  forecastPath,
  localPath,
  matchSnowfallRanking,
  snowCoverApi,
  snowCoverPath,
  snowfallRankingPath,
  weatherMapApi,
  weatherMapPath,
} from './model';
import { guide } from './pages/guide';
import { errorResponse, pageResponse, requestView } from './respond';
import { dataPage } from './routes';

export function createWebApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.onError((error, c) => {
    logError('web', error, executionContextOf(c));
    return errorResponse(c.env, c.req.raw, isTransientD1Error(error) ? 503 : 500);
  });
  app.use('*', async (c, next) => {
    await next();
    if (c.env.NOINDEX && !c.res.headers.has('X-Robots-Tag')) c.header('X-Robots-Tag', 'noindex, follow');
  });
  // Configured tokens are served by Workers Static Assets before this fallback.
  app.get('/.well-known/openai-apps-challenge', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }));
  app.get('/.well-known/powdercrawl-release', (c) => {
    const headers = { 'Cache-Control': 'no-store' };
    if (!c.env.NOINDEX) return c.body(null, 404, headers);
    const versionId = c.env.WORKER_VERSION?.id;
    if (!versionId) return c.body(null, 503, headers);
    return c.json({ environment: 'staging', versionId }, 200, headers);
  });
  for (const path of [...serverCardPaths, ...ardPaths]) {
    // Public read-only metadata for browser clients. SEP-2127 asks for these CORS headers on the card.
    app.use(
      path,
      cors({
        origin: '*',
        allowMethods: ['GET'],
        allowHeaders: ['Content-Type', 'If-None-Match'],
        exposeHeaders: ['ETag'],
      }),
    );
  }
  for (const path of serverCardPaths) app.get(path, (c) => serverCard(c.req.raw, appEnabled(c.env)));
  for (const path of ardPaths) app.get(path, (c) => ardManifest(c.req.raw));
  app.use(snowCoverApi + '/*', cors({ origin: '*', allowMethods: ['GET'], exposeHeaders: ['ETag'] }));
  app.get(snowCoverApi + '/*', async (c) => {
    const { snowCoverResponse } = await import('../viirs/api');
    return snowCoverResponse(c.req.raw, c.env, (task) => c.executionCtx.waitUntil(task));
  });
  app.use(weatherMapApi + '/*', cors({ origin: '*', allowMethods: ['GET'], exposeHeaders: ['ETag'] }));
  app.get(weatherMapApi + '/*', async (c) => {
    if (c.env.FORECAST_ENABLED !== 'true') return c.body(null, 404);
    const { weatherMapResponse } = await import('../weather-map/api');
    return weatherMapResponse(c.req.raw, c.env, (task) => c.executionCtx.waitUntil(task));
  });
  app.get('*', async (c) => {
    const url = new URL(c.req.url);
    const { lang, path, explicitMd, format } = requestView(url, c.req.header('Accept') ?? null);
    const now = Date.now();
    const forecastEnabled = c.env.FORECAST_ENABLED === 'true';
    const record = requestRecord(c.req.raw);
    const generation = { rowsRead: 0 };
    record.lang = lang;
    record.readers.push(generation);
    const snowData = (bookmark?: D1SessionBookmark | null) => {
      const data = new SnowData(c.env.DB, url.origin, lang, now, bookmark);
      record.readers.push(data);
      return data;
    };
    if (isSitemap(url.pathname) && typeof caches !== 'undefined') {
      const key = new Request(url.origin + url.pathname + '?__pc_build=' + (c.env.WORKER_VERSION?.id ?? 'local'));
      const cached = await caches.default.match(key);
      const response = cached
        ? new Response(cached.body, cached)
        : (await discovery(url.pathname, url.origin, snowData()))!;
      if (!cached) {
        const stored = response.clone();
        stored.headers.set('Cache-Control', 'public, max-age=86400');
        c.executionCtx.waitUntil(caches.default.put(key, stored));
      }
      response.headers.set('Cache-Control', 'public, max-age=3600');
      response.headers.set('X-Powdercrawl-Cache', cached ? 'hit' : 'miss');
      record.cache = cached ? 'hit' : 'miss';
      return response;
    }
    if (['/llms.txt', '/robots.txt', apiCatalogPath].includes(url.pathname) || isSitemap(url.pathname)) {
      return (await discovery(
        url.pathname,
        url.origin,
        snowData(),
        webEnabled(c.env),
        appEnabled(c.env),
        forecastEnabled,
      ))!;
    }
    if (format) record.format = format;
    if (!format) return errorResponse(c.env, c.req.raw, 406);

    if (path === snowCoverPath || path === '/ja' + snowCoverPath) {
      if (path !== snowCoverPath) {
        url.pathname = snowCoverPath + (explicitMd ? '.md' : '');
        return c.redirect(url.href, 308);
      }
      const { snowCoverPage } = await import('./pages/snow-cover');
      return snowCoverPage(c.env, c.req.raw, lang, format);
    }

    if (path === avalanchePath || path === '/ja' + avalanchePath) {
      if (!webEnabled(c.env)) return errorResponse(c.env, c.req.raw, 404);
      if (path !== avalanchePath) {
        url.pathname = avalanchePath + (explicitMd ? '.md' : '');
        return c.redirect(url.href, 308);
      }
      const { avalanchePage } = await import('./pages/avalanche');
      return avalanchePage(c.env, c.req.raw, lang, format);
    }

    const forecastRoute = path.startsWith('/ja/') ? path.slice(3) : path;
    if (forecastRoute === forecastPath || forecastRoute === weatherMapPath) {
      if (!forecastEnabled) return errorResponse(c.env, c.req.raw, 404);
      // Sites that link here, such as ChatGPT, append utm_* parameters, which the strict forecast query rejects.
      const tracking = [...url.searchParams.keys()].filter((name) => name.startsWith('utm_'));
      for (const name of tracking) url.searchParams.delete(name);
      if (path !== forecastRoute) url.pathname = forecastRoute + (explicitMd ? '.md' : '');
      if (path !== forecastRoute || tracking.length) return c.redirect(url.href, 308);
      if (path === weatherMapPath) {
        const { weatherMapPage } = await import('./pages/weather-map');
        return weatherMapPage(c.env, c.req.raw, lang, format, (task) => c.executionCtx.waitUntil(task));
      }
      // Forecasts have their own expiry, independent of observation revisions.
      const { forecastPage } = await import('./pages/forecast');
      const page = await forecastPage(c.env, c.req.raw, url, lang, c.executionCtx);
      const response = await pageResponse(page, {
        env: c.env,
        path,
        url,
        lang,
        format,
        request: c.req.raw,
        status: page.status,
        retryAfterSeconds: page.status === 429 ? limitPeriodSeconds : undefined,
      });
      response.headers.set('Cache-Control', 'no-store');
      response.headers.set('Referrer-Policy', 'no-referrer');
      return response;
    }

    const region = url.searchParams.get('region');
    const ranking = matchSnowfallRanking(path);
    const area = region !== null && ranking && !ranking.region ? resolveRegionFilter(region) : undefined;
    if (area && ranking) {
      const target = snowfallRankingPath(ranking.hours, area.id);
      url.pathname = localPath(target, lang) + (explicitMd ? '.md' : '');
      url.searchParams.delete('region');
      url.search = cacheQuery(target, url) ?? url.search;
      return c.redirect(url.href, 308);
    }
    const query = cacheQuery(path, url);
    if (query !== null && query !== url.search) {
      url.search = query;
      return c.redirect(url.href, 308);
    }
    const edge = typeof caches !== 'undefined' && query !== null ? caches.default : undefined;
    const key = edge
      ? await cacheKey(c.env, url, now, pageCacheScope(path, format), generation, { ctx: c.executionCtx })
      : null;
    record.cache = edge && key ? 'miss' : 'bypass';
    if (edge && key) {
      const cached = await edge.match(key.request);
      if (cached) {
        record.cache = 'hit';
        const response = new Response(cached.body, cached);
        response.headers.set('Cache-Control', 'public, no-cache, must-revalidate');
        response.headers.set('X-Powdercrawl-Cache', 'hit');
        return conditional(response, c.req.raw);
      }
    }

    let page = guide(path, lang, url.origin, c.env);
    if (!page) {
      try {
        page = await dataPage({
          data: snowData(key?.bookmark),
          path,
          url,
          lang,
          forecastEnabled,
          avalancheAvailable: webEnabled(c.env) ? (place) => approvedPlace(c.env, place) : undefined,
        });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return errorResponse(c.env, c.req.raw, 400, { detail: error.message });
      }
    }
    if (!page) return errorResponse(c.env, c.req.raw, 404);
    const response = await pageResponse(page, { env: c.env, path, url, lang, format, request: c.req.raw });
    if (edge && key && response.status === 200) {
      const stored = response.clone();
      stored.headers.set('Cache-Control', edgeCacheControl);
      c.executionCtx.waitUntil(edge.put(key.request, stored));
      response.headers.set('X-Powdercrawl-Cache', 'miss');
    }
    return response;
  });
  return app;
}
