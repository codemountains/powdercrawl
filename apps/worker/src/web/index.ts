import { SnowData } from '@powdercrawl/snow-data/query';
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from '../env';
import { executionContextOf, logError, requestRecord } from '../observability';
import { cacheKey, cacheQuery, edgeCacheControl, pageCacheScope } from './cache';
import { apiCatalogPath, ardManifest, ardPaths, discovery, isSitemap, serverCard, serverCardPaths } from './discovery';
import { conditional, preferredFormat, representation } from './http';
import {
  type Locale,
  link,
  localPath,
  matchSnowfallRanking,
  type Page,
  snowfallRankingPath,
  translator,
} from './model';
import { guide } from './pages/guide';
import { renderPage } from './render/page';
import { canonicalPageUrl, dataPage, markdownPath } from './routes';

export function createWebApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.onError((error, c) => {
    logError('web', error, executionContextOf(c));
    return c.text('Internal Server Error', 500);
  });
  app.use('*', async (c, next) => {
    await next();
    if (c.env.NOINDEX) c.header('X-Robots-Tag', 'noindex, follow');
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
  for (const path of serverCardPaths) app.get(path, (c) => serverCard(c.req.raw));
  for (const path of ardPaths) app.get(path, (c) => ardManifest(c.req.raw));
  app.get('*', async (c) => {
    const url = new URL(c.req.url);
    const en = url.pathname === '/en' || url.pathname.startsWith('/en/');
    const lang: Locale = en ? 'en' : 'ja';
    const now = Date.now();
    const data = new SnowData(c.env.DB, url.origin, lang, now);
    const record = requestRecord(c.req.raw);
    // The cache generation read happens outside the query context, so it has its own counter.
    const generation = { rowsRead: 0 };
    record.lang = lang;
    record.readers.push(data, generation);
    if (isSitemap(url.pathname) && typeof caches !== 'undefined') {
      // Sitemaps list only the station catalog, which changes a few times a year.
      // A day-old copy is acceptable, so this key skips the D1 revision read.
      const key = new Request(url.origin + url.pathname + '?__pc_build=' + (c.env.WORKER_VERSION?.id ?? 'local'));
      const cached = await caches.default.match(key);
      const response = cached ? new Response(cached.body, cached) : (await discovery(url.pathname, url.origin, data))!;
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
      return (await discovery(url.pathname, url.origin, data))!;
    }
    const localizedPath = (en ? url.pathname.slice(3) : url.pathname) || '/';
    const explicitMd = localizedPath.endsWith('.md');
    const path = explicitMd ? localizedPath.slice(0, -3) || '/' : localizedPath;
    const format = explicitMd ? 'markdown' : preferredFormat(c.req.header('Accept') ?? null);
    if (format) record.format = format;
    if (!format) return new Response(null, { status: 406, headers: { Vary: 'Accept', 'Cache-Control': 'no-store' } });

    // Redirect the optional query spelling to the same citation URL used by MCP.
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
    // Redirect parameters the page does not read, repeats and other spellings of a value to the one URL
    // that the edge cache stores, so a query cannot bypass the cache.
    const query = cacheQuery(path, url);
    if (query !== null && query !== url.search) {
      url.search = query;
      return c.redirect(url.href, 308);
    }
    const edge = typeof caches !== 'undefined' && query !== null ? caches.default : undefined;
    const key = edge ? await cacheKey(c.env, url, now, pageCacheScope(path, format), generation) : null;
    record.cache = edge && key ? 'miss' : 'bypass';
    if (edge && key) {
      const cached = await edge.match(key);
      if (cached) {
        record.cache = 'hit';
        const response = new Response(cached.body, cached);
        response.headers.set('Cache-Control', 'public, no-cache, must-revalidate');
        response.headers.set('X-Powdercrawl-Cache', 'hit');
        return conditional(response, c.req.raw);
      }
    }

    let page = guide(path, lang, url.origin, c.env);
    let status = 200;
    if (!page) {
      try {
        page = await dataPage(data, path, url, lang);
        if (!page) status = 404;
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        status = 400;
      }
    }
    if (page === null) {
      const bad = status === 400;
      const t = translator(lang);
      const errorPage: Page = {
        title: bad ? t('検索条件を確認してください', 'Invalid query') : t('ページが見つかりません', 'Page not found'),
        description: bad
          ? t(
              '地域名、観測所番号、対象期間、検索条件の範囲をご確認ください。',
              'Check the area, station numbers, time window and filter bounds.',
            )
          : t('観測所一覧から地点を選べます。', 'Choose a station from the station directory.'),
        sections: [{ links: [link(t('観測所一覧', 'Station directory'), localPath('/stations', lang))] }],
      };
      page = errorPage;
    }
    const headers = new Headers({
      'Content-Type': (format === 'markdown' ? 'text/markdown' : 'text/html') + '; charset=utf-8',
      'Content-Language': lang,
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Accept',
      'Cache-Control':
        status !== 200 ? 'no-store' : page.dataset ? 'public, no-cache, must-revalidate' : 'public, max-age=300',
      // Agents that strip <head> still learn the other representation of this view from the response.
      Link:
        '<' +
        canonicalPageUrl(path, url, lang) +
        '>; rel="canonical", <' +
        url.origin +
        (format === 'markdown' ? localPath(path, lang) : markdownPath(path, lang)) +
        url.search +
        '>; rel="alternate"; type="' +
        (format === 'markdown' ? 'text/html' : 'text/markdown') +
        '"',
    });
    if (url.search || status !== 200 || format === 'markdown') headers.set('X-Robots-Tag', 'noindex, follow');
    const body = renderPage(page, path, url, lang, format === 'markdown');
    const response = await representation(body, headers, c.req.raw, status);
    if (edge && key && response.status === 200) {
      // Keep browser copies revalidating. The edge copy has a short, bounded life
      // and is addressable only through a versioned, representation-specific key.
      const stored = response.clone();
      stored.headers.set('Cache-Control', edgeCacheControl);
      c.executionCtx.waitUntil(edge.put(key, stored));
      response.headers.set('X-Powdercrawl-Cache', 'miss');
    }
    return response;
  });
  return app;
}
