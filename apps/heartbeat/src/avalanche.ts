import { HOUR, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import { parseAreas, parseRatings } from '../../worker/src/avalanche/provider';
import { readBounded } from '../../worker/src/ingest/shared/fetch';

export interface AvalancheEnv {
  JAN_RATINGS_URL?: string;
  JAN_AREAS_URL?: string;
  AVALANCHE_CACHE?: KVNamespace;
}

type Source = 'ratings' | 'areas';
type Entry = { expiration: number; value: object };

// Rotate keys with the configured feed without recording its address in KV.
async function cacheKey(source: Source, url: URL) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.href));
  const id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return 'jan:v1:' + source + ':' + id;
}

function expiration(source: Source, headers: Headers, now: number) {
  const control = headers.get('Cache-Control') ?? '';
  if (/\b(?:no-store|no-cache|private)\b/i.test(control)) return 0;
  let seconds = source === 'ratings' ? 900 : 3600;
  for (const match of control.matchAll(/\b(?:s-maxage|max-age)\s*=\s*"?(\d+)/gi))
    seconds = Math.min(seconds, Number(match[1]));
  const age = Number(headers.get('Age') ?? 0);
  if (!Number.isSafeInteger(age) || age < 0) return 0;
  const end = now + (seconds - age) * 1000;
  // KV takes an absolute Unix timestamp in whole seconds. Never round up past 22:00 JST.
  const until = source === 'ratings' ? Math.min(end, jstDayStart(now) + 22 * HOUR) : end;
  return Math.floor(until / 1000);
}

function validate(source: Source, value: object, now: number) {
  return source === 'ratings' ? parseRatings(value, now) : parseAreas(value) && value;
}

export async function relayAvalanche(env: AvalancheEnv, source: Source): Promise<object | null> {
  const endpoint = source === 'ratings' ? env.JAN_RATINGS_URL : source === 'areas' ? env.JAN_AREAS_URL : undefined;
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.nadare.jp') || url.port || url.username || url.password)
      return null;
    const kv = env.AVALANCHE_CACHE;
    const key = await cacheKey(source, url);
    const hit = await kv?.get<Entry>(key, 'json').catch(() => null);
    // KV reads are eventually consistent. Check our deadline even if an edge still has a copy.
    if (hit && Number.isSafeInteger(hit.expiration) && Date.now() < hit.expiration * 1000) {
      const current = validate(source, hit.value, Date.now());
      if (current) return current;
    }

    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const limit = source === 'ratings' ? 128 * 1024 : 2 * 1024 * 1024;
    const bytes = await readBounded(response.body, limit, 'Oversized JAN response.');
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    if (!value || typeof value !== 'object') return null;
    if (!kv) return value;

    // Strip expired ratings before storage. For malformed feeds the caller can still validate
    // its approved subset but the response must not be shared through KV.
    const now = Date.now();
    const validated = validate(source, value, now);
    const until = expiration(source, response.headers, now);
    if (validated && until * 1000 - Date.now() >= 60_000) {
      const entry: Entry = { expiration: until, value: validated };
      await kv.put(key, JSON.stringify(entry), { expiration: until }).catch(() => {});
    }
    return validated ?? value;
  } catch {
    // Network and parser errors can include the configured URL or the response body.
    return null;
  }
}
