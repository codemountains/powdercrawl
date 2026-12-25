import { readBounded } from '../../worker/src/ingest/shared/fetch';

export interface AvalancheEnv {
  JAN_RATINGS_URL?: string;
  JAN_AREAS_URL?: string;
}

export async function relayAvalanche(env: AvalancheEnv, source: 'ratings' | 'areas'): Promise<object | null> {
  const endpoint = source === 'ratings' ? env.JAN_RATINGS_URL : source === 'areas' ? env.JAN_AREAS_URL : undefined;
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.nadare.jp') || url.port || url.username || url.password)
      return null;
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const limit = source === 'ratings' ? 128 * 1024 : 2 * 1024 * 1024;
    const bytes = await readBounded(response.body, limit, 'Oversized JAN response.');
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    return value && typeof value === 'object' ? value : null;
  } catch {
    // Network and parser errors can include the configured URL or the response body.
    return null;
  }
}
