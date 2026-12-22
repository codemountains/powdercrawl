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

export const revisionReuseMs = 60_000;

interface Revision {
  version: number;
  upper_air_version: number;
  cache_secret: string;
}

/**
 * The bookmark is the D1 position the revision was read at. Data read from a session that starts
 * there is at least as new as the revision, so a lagging read replica cannot store older data
 * under a newer revision's key.
 */
interface HeldRevision {
  readAt: number;
  revision: Revision;
  bookmark: D1SessionBookmark | null;
}

export interface CacheKey {
  request: Request;
  bookmark?: D1SessionBookmark | null;
}

type Defer = Pick<ExecutionContext, 'waitUntil'>;

// Only settled values are kept: a pending read belongs to the request that started it.
const revisions = new WeakMap<D1Database, HeldRevision>();
// Bindings whose next read must come from D1, after this isolate ran a Cron trigger that may have published.
const republished = new WeakSet<D1Database>();
// A read a request started early, before it knew it would need the revision.
const prefetched = new WeakMap<Request, Promise<HeldRevision>>();

function fresh(held: HeldRevision | undefined, now: number): held is HeldRevision {
  return !!held && now >= held.readAt && now - held.readAt < revisionReuseMs;
}

/**
 * Isolates in one Cloudflare location share the revision through the Cache API, which only this
 * Worker can read. The entry keeps the time of its D1 read, so a publication still applies within
 * revisionReuseMs however many isolates pass it on.
 */
function sharedKey(origin: string, env: Env) {
  return new Request(origin + '/__powdercrawl/web-revision?__pc_build=' + (env.WORKER_VERSION?.id ?? 'local'));
}

function logRevision(rowsRead: number, reuse?: 'isolate' | 'location') {
  const reused = reuse ? { reused: true, ...(reuse === 'location' ? { shared: true } : {}) } : {};
  console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead, rowsWritten: 0, ...reused }));
}

async function readRevision(
  env: Env,
  edge: Cache | undefined,
  key: Request,
  now: number,
  reader?: { rowsRead: number },
  ctx?: Defer,
) {
  // The primary has every publication, so pages still reflect one within revisionReuseMs.
  const session = env.DB.withSession('first-primary');
  const { results, meta } = await session
    .prepare('SELECT version, upper_air_version, cache_secret FROM web_revision WHERE id=1')
    .all<Revision>();
  logRevision(meta.rows_read);
  if (reader) reader.rowsRead += meta.rows_read;
  const entry: HeldRevision = { readAt: now, revision: results[0], bookmark: session.getBookmark() };
  revisions.set(env.DB, entry);
  republished.delete(env.DB);
  if (edge) {
    const headers = { 'Cache-Control': 'public, max-age=' + Math.ceil(revisionReuseMs / 1000) };
    const write = edge.put(key, Response.json(entry, { headers })).catch(() => {});
    // The response need not wait for the write, but Workers cancels it unless the request holds it.
    if (ctx) ctx.waitUntil(write);
    else await write;
  }
  return entry;
}

/**
 * With eager, the D1 read starts alongside the Cache API lookup instead of after a miss, for a
 * request whose CPU work would otherwise hold back the D1 read until it finishes.
 */
async function publishedRevision(
  env: Env,
  origin: string,
  now: number,
  reader?: { rowsRead: number },
  ctx?: Defer,
  eager = false,
) {
  const held = revisions.get(env.DB);
  if (fresh(held, now)) {
    logRevision(0, 'isolate');
    return held;
  }
  const edge = typeof caches !== 'undefined' ? caches.default : undefined;
  const key = sharedKey(origin, env);
  const shared = edge && !republished.has(env.DB);
  const fromD1 = eager || !shared ? readRevision(env, edge, key, now, reader, ctx) : undefined;
  // An eager read can fail while the lookup is pending. The caller still receives that rejection.
  fromD1?.catch(() => {});
  if (shared) {
    const response = await edge.match(key).catch(() => undefined);
    const entry = (await response?.json().catch(() => undefined)) as HeldRevision | undefined;
    if (fresh(entry, now)) {
      logRevision(0, 'location');
      revisions.set(env.DB, entry);
      return entry;
    }
  }
  return fromD1 ?? readRevision(env, edge, key, now, reader, ctx);
}

/** Starts the revision read for a request that will build a cache key, so it overlaps work done before that. */
export function prefetchRevision(env: Env, request: Request, now: number, reader: { rowsRead: number }, ctx: Defer) {
  const read = publishedRevision(env, new URL(request.url).origin, now, reader, ctx, true);
  // A request that is not a tool call never awaits the read, which still warms the revision for the next one.
  ctx.waitUntil(read.catch(() => {}));
  prefetched.set(request, read);
}

export function forgetRevision(env: Env) {
  revisions.delete(env.DB);
  republished.add(env.DB);
}

export async function cacheKey(
  env: Env,
  url: URL,
  now: number,
  { format, catalogOnly, season, upperAir, privateInput }: CacheScope,
  reader?: { rowsRead: number },
  { request, ctx }: { request?: Request; ctx?: Defer } = {},
): Promise<CacheKey> {
  const key = new URL(url);
  key.searchParams.set('__pc_format', format);
  key.searchParams.set('__pc_build', env.WORKER_VERSION?.id ?? 'local');
  if (catalogOnly) {
    if (privateInput !== undefined) throw new Error('A private input needs the cache secret from D1.');
    return { request: new Request(key) };
  }

  const early = request && prefetched.get(request);
  if (request) prefetched.delete(request);
  const { revision, bookmark } = await (early ?? publishedRevision(env, url.origin, now, reader, ctx));
  key.searchParams.set('__pc_revision', String(upperAir ? revision.upper_air_version : revision.version));
  key.searchParams.set('__pc_window', upperAir ? String(upperAirReferenceAt(now)) : hourlyWindowKey(now));
  if (season) key.searchParams.set('__pc_season', expectedSeasonDate(now));
  if (privateInput !== undefined)
    key.searchParams.set('__pc_input', await keyedDigest(revision.cache_secret, privateInput));
  return { request: new Request(key), bookmark };
}

export function pageCacheScope(path: string, format: string): CacheScope {
  if (path === '/upper-air' || path.startsWith('/upper-air/')) return { format, upperAir: true };
  return { format, catalogOnly: path === '/stations' || path === '/regions', season: /^\/stations\/\d{5}$/.test(path) };
}

/** Forecast keys share the private key, but are independent of JMA publication revisions. */
export async function forecastDigest(
  env: Env,
  request: Request,
  now: number,
  input: string,
  reader: { rowsRead: number },
) {
  const early = prefetched.get(request);
  prefetched.delete(request);
  const { revision } = await (early ?? publishedRevision(env, new URL(request.url).origin, now, reader));
  return keyedDigest(revision.cache_secret, input);
}
