import { expectedSeasonDate } from '@powdercrawl/snow-data/jma/season';
import { hourlyWindowKey } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../env';
import { findRoute } from './routes';

/** How long the edge keeps a stored copy. */
export const edgeCacheControl = 'public, max-age=1800';

/** Whether the edge cache may store this page, as its route declares. */
export function cacheable(path: string, url: URL) {
  const cache = findRoute(path)?.route.cache;
  if (!cache) return false;
  if (!url.search) return true;
  return cache !== true && new RegExp('^\\?' + cache.param + '=(' + cache.choices.join('|') + ')$').test(url.search);
}

export interface CacheScope {
  /** Distinguishes representations of the same URL. */
  format: string;
  /** Station catalog migrations take effect with the next Worker build. */
  catalogOnly?: boolean;
  /** Results include the JMA season total, whose expected date moves once a day. */
  season?: boolean;
}

export async function cacheKey(env: Env, url: URL, now: number, { format, catalogOnly, season }: CacheScope) {
  const key = new URL(url);
  key.searchParams.set('__pc_format', format);
  key.searchParams.set('__pc_build', env.WORKER_VERSION?.id ?? 'local');
  if (catalogOnly) return new Request(key);

  const { results, meta } = await env.DB.prepare('SELECT version FROM web_revision WHERE id=1').all<{
    version: number;
  }>();
  console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead: meta.rows_read, rowsWritten: 0 }));
  // Read the generation before querying or matching. A slow put after a concurrent
  // publication can only populate the previous generation, never the new one.
  key.searchParams.set('__pc_revision', String(results[0].version));
  key.searchParams.set('__pc_window', hourlyWindowKey(now));
  if (season) key.searchParams.set('__pc_season', expectedSeasonDate(now));
  return new Request(key);
}

/** The router supplies the path without its language prefix or format suffix. */
export function pageCacheScope(path: string, format: string): CacheScope {
  return { format, catalogOnly: path === '/stations' || path === '/regions', season: /^\/stations\/\d{5}$/.test(path) };
}
