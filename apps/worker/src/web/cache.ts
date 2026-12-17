import { expectedSeasonDate } from '@powdercrawl/snow-data/jma/season';
import { upperAirReferenceAt } from '@powdercrawl/snow-data/query';
import { hourlyWindowKey } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../env';
import { findRoute } from './routes';

/** How long the edge keeps a stored copy. */
export const edgeCacheControl = 'public, max-age=1800';

/**
 * The query of the one URL under which the edge cache stores this page: the parameters its route reads,
 * in the route's order, each once and in canonical spelling. Null when the page is not stored.
 */
export function cacheQuery(path: string, url: URL) {
  const cache = findRoute(path)?.route.cache;
  if (!cache) return null;
  const query = new URLSearchParams();
  for (const [name, canonical] of Object.entries(cache === true ? {} : cache)) {
    const value = url.searchParams.get(name);
    if (value === null) continue;
    const spelling = canonical(value);
    if (spelling === null) return null;
    query.set(name, spelling);
  }
  const search = query.toString();
  return search && '?' + search;
}

/** Whether the edge cache may store this page: its route allows it and the URL is the canonical one. */
export function cacheable(path: string, url: URL) {
  return cacheQuery(path, url) === url.search;
}

export interface CacheScope {
  /** Distinguishes representations of the same URL. */
  format: string;
  /** Station catalog migrations take effect with the next Worker build. */
  catalogOnly?: boolean;
  /** Results include the JMA season total, whose expected date moves once a day. */
  season?: boolean;
  /** Radiosonde reports have their own publication generation and twice-daily time window. */
  upperAir?: boolean;
  /**
   * Input that identifies the result but must stay out of the key URL, which Workers Traces record.
   * The key carries its HMAC under the database's cache secret instead.
   */
  privateInput?: string;
}

let signing: { secret: string; key: Promise<CryptoKey> } | undefined;

async function keyedDigest(secret: string, input: string) {
  if (!secret) throw new Error('The cache secret is missing. Apply the D1 migrations.');
  if (signing?.secret !== secret) {
    const raw = new TextEncoder().encode(secret);
    signing = { secret, key: crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) };
  }
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await signing.key, new TextEncoder().encode(input)));
  return Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Builds the edge cache key. `reader` counts the D1 rows read for the current publication generation. */
export async function cacheKey(
  env: Env,
  url: URL,
  now: number,
  { format, catalogOnly, season, upperAir, privateInput }: CacheScope,
  reader?: { rowsRead: number },
) {
  const key = new URL(url);
  key.searchParams.set('__pc_format', format);
  key.searchParams.set('__pc_build', env.WORKER_VERSION?.id ?? 'local');
  if (catalogOnly) {
    if (privateInput !== undefined) throw new Error('A private input needs the cache secret from D1.');
    return new Request(key);
  }

  const revisionSql = upperAir
    ? 'SELECT upper_air_version AS version, cache_secret FROM web_revision WHERE id=1'
    : 'SELECT version, cache_secret FROM web_revision WHERE id=1';
  const { results, meta } = await env.DB.prepare(revisionSql).all<{
    version: number;
    cache_secret: string;
  }>();
  console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead: meta.rows_read, rowsWritten: 0 }));
  if (reader) reader.rowsRead += meta.rows_read;
  // Read the generation before querying or matching. A slow put after a concurrent
  // publication can only populate the previous generation, never the new one.
  key.searchParams.set('__pc_revision', String(results[0].version));
  key.searchParams.set('__pc_window', upperAir ? String(upperAirReferenceAt(now)) : hourlyWindowKey(now));
  if (season) key.searchParams.set('__pc_season', expectedSeasonDate(now));
  if (privateInput !== undefined)
    key.searchParams.set('__pc_input', await keyedDigest(results[0].cache_secret, privateInput));
  return new Request(key);
}

/** The router supplies the path without its language prefix or format suffix. */
export function pageCacheScope(path: string, format: string): CacheScope {
  if (path === '/upper-air' || path.startsWith('/upper-air/')) return { format, upperAir: true };
  return { format, catalogOnly: path === '/stations' || path === '/regions', season: /^\/stations\/\d{5}$/.test(path) };
}
