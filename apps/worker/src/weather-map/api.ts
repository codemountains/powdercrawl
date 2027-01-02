import type { Env } from '../env';
import { requestRecord } from '../observability';
import { conditional } from '../web/http';
import { weatherMapApi } from '../web/model';
import { snowTile } from './analysis';
import { framePath } from './schema';
import { weatherManifest, weatherMapPrefix } from './service';

function error(status: 400 | 404 | 503) {
  const message =
    status === 400 ? 'Invalid map query.' : status === 404 ? 'Unknown map asset.' : 'Weather map unavailable.';
  return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function frame(env: Env, path: string) {
  if (env.RAW_WRITES_ENABLED === 'false') return;
  const file = await env.RAW.get(weatherMapPrefix + path);
  if (!file) return;
  return new Response(file.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'public, max-age=3600, no-transform',
      'X-Content-Type-Options': 'nosniff',
      ETag: file.httpEtag,
    },
  });
}

export async function weatherMapResponse(request: Request, env: Env, waitUntil: ExecutionContext['waitUntil']) {
  const url = new URL(request.url);
  const record = requestRecord(request);
  if (url.search) return error(400);
  try {
    if (url.pathname === weatherMapApi) {
      record.format = 'json';
      const index = await weatherManifest(env, url.origin, waitUntil);
      return index ? Response.json(index, { headers: { 'Cache-Control': 'no-store' } }) : error(503);
    }
    const path = url.pathname.slice(weatherMapApi.length + 1);
    const analysis = path.startsWith('snow/');
    if (!analysis && !framePath.test(path)) return error(404);
    record.format = path.endsWith('.geojson') ? 'geojson' : analysis ? 'png' : 'binary';
    const cache = typeof caches === 'undefined' ? undefined : caches.default;
    const key = new Request(url);
    const cached = await cache?.match(key);
    record.cache = cached ? 'hit' : 'miss';
    const response = cached ?? (analysis ? await snowTile(path, url.origin, waitUntil) : await frame(env, path));
    if (!response) return error(404);
    if (!cached && cache) waitUntil(cache.put(key, response.clone()));
    if (analysis) return conditional(response, request);
    // The Cache API does not retain encodeBody. Cache the exact R2 bytes, and
    // announce gzip only at the HTTP boundary so a hit cannot compress twice.
    const headers = new Headers(response.headers);
    headers.set('Content-Encoding', 'gzip');
    return conditional(new Response(response.body, { headers, encodeBody: 'manual' }), request);
  } catch {
    return error(503);
  }
}
