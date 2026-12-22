import { readBounded } from '../ingest/shared/fetch.ts';
import type { Model } from './provider.ts';

// Model inputs for Japan. The metadata API publishes each component of a seamless forecast separately.
const domains = {
  jma_seamless: ['jma_msm', 'jma_gsm'],
  ecmwf_ifs: ['ecmwf_ifs'],
  gfs_seamless: ['ncep_gfs013', 'ncep_gfs025'],
  icon_seamless: ['dwd_icon_global_native'],
} satisfies Record<Model, string[]>;
const key = 'forecast:availability:v1';
const propagationMs = 10 * 60_000;

async function readTimes(kv: KVNamespace) {
  return (await kv.get<Record<string, number>>(key, 'json')) ?? {};
}

export function availability(kv: KVNamespace) {
  return readTimes(kv).catch((): Record<string, number> => ({}));
}

/** Poll only public metadata on the free API. A change costs one KV write across all domains. */
export async function refreshUpdates(kv: KVNamespace, now: number, fetcher: typeof fetch = fetch): Promise<void> {
  // A failed read must stop the refresh. Starting from an empty record would erase stored times.
  const times = await readTimes(kv);
  let changed = false;
  await Promise.all(
    Object.values(domains)
      .flat()
      .map(async (domain) => {
        try {
          const response = await fetcher(`https://api.open-meteo.com/data/${domain}/static/meta.json`, {
            signal: AbortSignal.timeout(5000),
            redirect: 'manual',
          });
          if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error('Metadata unavailable');
          }
          const body = await readBounded(response.body, 16 * 1024, 'Oversized metadata');
          const { last_run_availability_time: seconds } = JSON.parse(new TextDecoder().decode(body));
          if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds * 1000 > now) throw new Error('Invalid time');
          const published = seconds * 1000;
          if (published > (times[domain] ?? 0)) {
            times[domain] = published;
            changed = true;
          }
        } catch {
          console.warn(JSON.stringify({ operation: 'forecast.metadata_unavailable', domain }));
        }
      }),
  );
  if (changed) await kv.put(key, JSON.stringify(times));
}

export function outdated(times: Record<string, number>, model: Model, fetched: number, now: number): boolean {
  // Fetches during propagation might have reached a server that was still running the previous version.
  return domains[model].some((domain) => {
    const ready = times[domain] + propagationMs;
    return Number.isSafeInteger(ready) && ready <= now && fetched < ready;
  });
}
