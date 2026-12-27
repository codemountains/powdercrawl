import type { Env } from '../env';
import { requestRecord } from '../observability';
import { conditional } from '../web/http';
import { type Locale, snowCoverApi } from '../web/model';
import { readDays, SnowCoverError, snowCover, snowCoverQuery, viirsPrefix } from './service';

const noCache = { 'Cache-Control': 'no-store' };
const tilePattern = /^(\d{4}-\d{2}-\d{2})\/([2-9])\/(0|[1-9]\d{0,2})\/(0|[1-9]\d{0,2})\.png$/;

async function tile(request: Request, env: Env, waitUntil: ExecutionContext['waitUntil'], url: URL, lang: Locale) {
  const path = url.pathname.slice(snowCoverApi.length + 1);
  const match = tilePattern.exec(path);
  if (!match || Number(match[3]) >= 2 ** Number(match[2]) || Number(match[4]) >= 2 ** Number(match[2])) {
    throw new SnowCoverError(404, 'Unknown tile.');
  }
  const record = requestRecord(request);
  const cache = typeof caches !== 'undefined' ? caches.default : undefined;
  const key = new Request(url.origin + url.pathname);
  const cached = await cache?.match(key);
  record.cache = cached ? 'hit' : 'miss';
  if (cached) return conditional(cached, request);

  // The publisher uploads tiles first. Only serve days whose full set is ready.
  const days = await readDays(env, lang);
  if (!days.some((item) => item.date === match[1])) throw new SnowCoverError(404, 'Unknown date.');
  const file = await env.RAW.get(viirsPrefix + path);
  if (!file) throw new SnowCoverError(404, 'Unknown tile.');
  const response = new Response(file.body, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=3600',
      ETag: file.httpEtag,
    },
  });
  if (cache) waitUntil(cache.put(key, response.clone()));
  return conditional(response, request);
}

export async function snowCoverResponse(request: Request, env: Env, waitUntil: ExecutionContext['waitUntil']) {
  const url = new URL(request.url);
  const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'ja';
  const record = requestRecord(request);
  record.lang = lang;
  try {
    if (url.pathname !== snowCoverApi) {
      record.format = 'png';
      return await tile(request, env, waitUntil, url, lang);
    }
    record.format = 'json';
    const input = snowCoverQuery(url.searchParams, lang);
    const result = await snowCover(env, url.origin, lang, input);
    return Response.json(result, { headers: noCache });
  } catch (error) {
    if (error instanceof SnowCoverError) {
      return Response.json({ error: error.message }, { status: error.status, headers: noCache });
    }
    throw error;
  }
}
