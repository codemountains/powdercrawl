import { parseAreas, parseRatings } from '../../worker/src/avalanche/provider';
import { readBounded } from '../../worker/src/ingest/shared/fetch';

export interface AvalancheEnv {
  JAN_RATINGS_URL?: string;
  JAN_AREAS_URL?: string;
  AVALANCHE_CACHE?: KVNamespace;
}

type Source = 'ratings' | 'areas';
type Entry = { expiration: number; value: object };

// The approved set is part of the ratings feed's identity. Never reuse a subset after a scope change.
async function cacheKey(source: Source, url: URL, approved: ReadonlySet<string>) {
  const scope = JSON.stringify([url.href, [...approved].sort()]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
  const id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return 'jan:v2:' + source + ':' + id;
}

function expiration(source: Source, headers: Headers, now: number, deadline: number) {
  const control = headers.get('Cache-Control') ?? '';
  if (/\b(?:no-store|no-cache|private)\b/i.test(control)) return 0;
  let seconds = source === 'ratings' ? 900 : 3600;
  for (const match of control.matchAll(/\b(?:s-maxage|max-age)\s*=\s*"?(\d+)/gi))
    seconds = Math.min(seconds, Number(match[1]));
  const age = Number(headers.get('Age') ?? 0);
  if (!Number.isSafeInteger(age) || age < 0) return 0;
  const end = now + (seconds - age) * 1000;
  // KV takes an absolute Unix timestamp in whole seconds. Never round up past 22:00 JST.
  return Math.floor(Math.min(end, deadline) / 1000);
}

function validate(source: Source, value: object, now: number, approved: ReadonlySet<string>) {
  if (source === 'areas') return parseAreas(value) && { value, deadline: Infinity };
  const regions = parseRatings(value, now, approved);
  if (!regions || regions.length !== approved.size) return null;
  // parseRatings strips expired bulletins. A list of region names with no ratings can
  // keep its normal TTL. Any remaining bulletin caps the entire entry at its own deadline.
  let deadline = Infinity;
  for (const { avalanche_information: bulletin } of regions) {
    if (bulletin) deadline = Math.min(deadline, Date.parse(bulletin.expires_at));
  }
  return { value: regions, deadline };
}

export async function relayAvalanche(
  env: AvalancheEnv,
  source: Source,
  approvedCodes?: string[],
): Promise<object | null> {
  const endpoint = source === 'ratings' ? env.JAN_RATINGS_URL : source === 'areas' ? env.JAN_AREAS_URL : undefined;
  const approved = new Set(source === 'ratings' ? approvedCodes : undefined);
  if (!endpoint || (source === 'ratings' && !approved.size)) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.nadare.jp') || url.port || url.username || url.password)
      return null;
    const kv = env.AVALANCHE_CACHE;
    const key = await cacheKey(source, url, approved);
    const hit = await kv?.get<Entry>(key, 'json').catch(() => null);
    // KV reads are eventually consistent. Check our deadline even if an edge still has a copy.
    if (hit && Number.isSafeInteger(hit.expiration) && Date.now() < hit.expiration * 1000) {
      const current = validate(source, hit.value, Date.now(), approved);
      if (current) return current.value;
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
    const now = Date.now();
    const validated = validate(source, value, now, approved);
    if (!validated) return null;
    const until = expiration(source, response.headers, now, validated.deadline);
    if (kv && until * 1000 - Date.now() >= 60_000) {
      const entry: Entry = { expiration: until, value: validated.value };
      await kv.put(key, JSON.stringify(entry), { expiration: until }).catch(() => {});
    }
    return validated.value;
  } catch {
    // Network and parser errors can include the configured URL or the response body.
    return null;
  }
}
