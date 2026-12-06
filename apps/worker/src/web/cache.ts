import { expectedSeasonDate } from '@powdercrawl/snow-data/jma/season';
import { hourlyWindowKey } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../env';
import { findRoute } from './routes';

/** Whether the edge cache may store this page, as its route declares. */
export function cacheable(path: string, url: URL) {
  const cache = findRoute(path)?.route.cache;
  if (!cache) return false;
  if (!url.search) return true;
  return cache !== true && new RegExp('^\\?' + cache.param + '=(' + cache.choices.join('|') + ')$').test(url.search);
}

export async function cacheKey(env: Env, url: URL, format: string, now: number) {
  const { results, meta } = await env.DB.prepare('SELECT version FROM web_revision WHERE id=1').all<{
    version: number;
  }>();
  console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead: meta.rows_read, rowsWritten: 0 }));
  // Read the generation before querying or matching. A slow put after a concurrent
  // publication can only populate the previous generation, never the new one.
  const key = new URL(url);
  key.searchParams.set('__pc_format', format);
  key.searchParams.set('__pc_revision', String(results[0].version));
  key.searchParams.set('__pc_window', hourlyWindowKey(now));
  if (/\/stations\/\d{5}(?:\.md)?$/.test(url.pathname)) key.searchParams.set('__pc_season', expectedSeasonDate(now));
  key.searchParams.set('__pc_build', env.WORKER_VERSION?.id ?? 'local');
  return new Request(key);
}
