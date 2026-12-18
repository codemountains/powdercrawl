import { expectedSeasonDate } from '@powdercrawl/snow-data/jma/season';
import { upperAirReferenceAt } from '@powdercrawl/snow-data/query';
import { hourlyWindowKey } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../env';
import { findRoute } from './routes';

export const edgeCacheControl = 'public, max-age=1800';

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

export function cacheable(path: string, url: URL) {
  return cacheQuery(path, url) === url.search;
}

export interface CacheScope {
  format: string;
  catalogOnly?: boolean;
  season?: boolean;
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

/**
 * How long an isolate reuses the publication revisions it read. Most requests are edge cache hits,
 * and reading the revisions on each of them was the most frequent D1 query. A publication therefore
 * reaches the cached pages of an isolate within this time.
 */
export const revisionReuseMs = 60_000;

interface Revision {
  version: number;
  upper_air_version: number;
  cache_secret: string;
}

// Only settled values are kept: a pending read belongs to the request that started it.
const revisions = new WeakMap<D1Database, { readAt: number; revision: Revision }>();

async function publishedRevision(env: Env, now: number, reader?: { rowsRead: number }) {
  const held = revisions.get(env.DB);
  if (held && now >= held.readAt && now - held.readAt < revisionReuseMs) {
    console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead: 0, rowsWritten: 0, reused: true }));
    return held.revision;
  }
  const { results, meta } = await env.DB.prepare(
    'SELECT version, upper_air_version, cache_secret FROM web_revision WHERE id=1',
  ).all<Revision>();
  console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead: meta.rows_read, rowsWritten: 0 }));
  if (reader) reader.rowsRead += meta.rows_read;
  revisions.set(env.DB, { readAt: now, revision: results[0] });
  return results[0];
}

export function forgetRevision(env: Env) {
  revisions.delete(env.DB);
}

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

  const revision = await publishedRevision(env, now, reader);
  key.searchParams.set('__pc_revision', String(upperAir ? revision.upper_air_version : revision.version));
  key.searchParams.set('__pc_window', upperAir ? String(upperAirReferenceAt(now)) : hourlyWindowKey(now));
  if (season) key.searchParams.set('__pc_season', expectedSeasonDate(now));
  if (privateInput !== undefined)
    key.searchParams.set('__pc_input', await keyedDigest(revision.cache_secret, privateInput));
  return new Request(key);
}

export function pageCacheScope(path: string, format: string): CacheScope {
  if (path === '/upper-air' || path.startsWith('/upper-air/')) return { format, upperAir: true };
  return { format, catalogOnly: path === '/stations' || path === '/regions', season: /^\/stations\/\d{5}$/.test(path) };
}
