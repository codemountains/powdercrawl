import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { measureD1, type Usage } from './usage';

export type IngestEnv = Pick<Env, 'DB' | 'RAW'> & {
  RAW_WRITES_ENABLED?: string;
  /** Optional Worker secret. When set, hourly ingestion pings it after each publication. */
  INGEST_HEARTBEAT_URL?: string;
  /** Optional Worker secret for first publication of the previous JST day's historical CSV. */
  OBSDL_HEARTBEAT_URL?: string;
};

export function assertRawWrites(env: IngestEnv) {
  if (env.RAW_WRITES_ENABLED === 'false') throw new Error('R2 operations suspended by RAW_WRITES_ENABLED');
}

/** IDs of the active snow stations in ID order. Parsers keep only these stations. */
export async function activeStations(db: D1Database, usage: Usage): Promise<Set<string>> {
  const { results } = await measureD1(
    usage,
    db.prepare('SELECT id FROM stations WHERE is_active=1 AND snow_id IS NOT NULL ORDER BY id').all<{ id: string }>(),
  );
  const stations = new Set(results.map((row) => row.id));
  if (!stations.size) throw new Error('snow station master is empty');
  return stations;
}

export interface RawFile {
  bytes: ArrayBuffer;
  sha256: string;
  fetchedAt: number;
}

/** A stored JMA file, or null when nothing is stored at the key. */
export async function readRaw(env: IngestEnv, key: string, usage: Usage): Promise<RawFile | null> {
  usage.r2Gets++;
  const object = await env.RAW.get(key);
  if (!object) return null;
  const bytes = await object.arrayBuffer();
  const fetchedAt = Number(object.customMetadata?.fetchedAt ?? object.uploaded.getTime());
  const sha256 = object.customMetadata?.sha256 ?? (await sha256Hex(bytes));
  return { bytes, sha256, fetchedAt };
}

/**
 * Stores a downloaded JMA CSV under a key that is never overwritten.
 * Returns false when another invocation already stored an object at the key.
 */
export async function putRaw(
  env: IngestEnv,
  key: string,
  bytes: ArrayBuffer,
  { sourceUrl, sha256, fetchedAt }: { sourceUrl: string; sha256: string; fetchedAt: number },
  usage: Usage,
) {
  usage.r2Puts++;
  const stored = await env.RAW.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'text/csv; charset=Shift_JIS' },
    customMetadata: { sourceUrl, sha256, fetchedAt: String(fetchedAt) },
  });
  if (stored) usage.bytesStored += bytes.byteLength;
  return stored !== null;
}
