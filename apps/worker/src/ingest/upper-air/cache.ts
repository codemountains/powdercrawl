import { DAY } from '@powdercrawl/snow-data/jma/source';
import { upperAirStations } from '@powdercrawl/snow-data/stations/upper-air';
import { readBounded } from '../shared/fetch';
import type { Usage } from '../shared/usage';

// The two caches serve the same JMA gateway objects under different keys.
const roots = {
  jp: 'https://global-cache-of-japan.s3.ap-northeast-1.amazonaws.com/wis2/data/wis2/',
  uk_us: 'https://wis2globalcache.s3.amazonaws.com/data/',
};
const core = 'jp-jma-gts-to-wis2/data/core/I/U/';
export type Cache = keyof typeof roots;
export interface Candidate {
  cache: Cache;
  sourceUrl: string;
  etag: string;
  size: number;
  modifiedAt: number;
  referenceAt: number;
  wmoId: string;
  bulletin: string;
  bbb: string;
}

const maxObject = 512 * 1024;
const maxPage = 1024 * 1024;
const maxPages = 12; // Across the four prefixes on one host.

export class CacheError extends Error {
  constructor(
    message: string,
    readonly retryAfter?: string | null,
  ) {
    super(message);
  }
}

async function download(url: URL, limit: number, usage: Usage, etag?: string) {
  usage.fetches++;
  const response = await fetch(url.href, {
    redirect: 'manual',
    signal: AbortSignal.timeout(8_000),
    headers: etag ? { 'If-Match': etag } : undefined,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    const message = 'WIS2 HTTP ' + response.status;
    if (response.status === 429 || response.status >= 500) {
      throw new CacheError(message, response.headers.get('Retry-After'));
    }
    throw new Error(message);
  }
  return readBounded(response.body, limit, 'oversized WIS2 response');
}

export async function downloadObject(item: Candidate, usage: Usage) {
  const url = new URL(item.sourceUrl);
  if (!url.href.startsWith(roots[item.cache] + core)) throw new Error('invalid WIS2 source');
  const bytes = await download(url, maxObject, usage, item.etag);
  if (bytes.length !== item.size) throw new Error('WIS2 size changed');
  return bytes.buffer;
}

// ListObjectsV2 emits flat XML records. Only read scalar fields, never evaluate
// markup or expand declarations. Do not mistake a partial page for an empty one.
function field(xml: string, name: string) {
  const start = xml.indexOf('<' + name + '>');
  const end = xml.indexOf('</' + name + '>', start);
  if (start === -1 || end === -1) throw new Error('missing S3 ' + name);
  return xml
    .slice(start + name.length + 2, end)
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

export function candidate(
  cache: Cache,
  sourceUrl: string,
  etag: string,
  size: number,
  modifiedAt: number,
  now: number,
): Candidate | undefined {
  const root = roots[cache] + core;
  if (!sourceUrl.startsWith(root) || sourceUrl.length > 640) throw new Error('unexpected S3 object key');
  const path = sourceUrl.slice(root.length);
  const id = /^([KS])\/C\/(6\d|7[0-5])\/RJTD\//.exec(path);
  if (!id) return;
  const bulletin = 'IU' + id[1] + 'C' + id[2] + 'RJTD';
  const file = path.slice(id[0].length);
  const match =
    /^(?:([A-Z0-9]+)\/\d{14}_\d+\/\d+\/)?A_(IU[KS]C\d\dRJTD)(\d\d)(00|12)00([A-Z]{3})?_C_RJTD_\d{14}_\d+\.bufr$/.exec(
      file,
    );
  // Ignore special observation times, but surface changes in the object layout.
  if (!match && /RJTD\d\d(?:06|18)00/.test(file)) return;
  if (
    !match ||
    match[2] !== bulletin ||
    (match[1] && match[1] !== bulletin + match[3] + match[4] + '00' + (match[5] ?? ''))
  ) {
    throw new Error('unrecognized WIS2 object key');
  }
  const station = upperAirStations.find((s) => s.number === Number(id[2]));
  if (
    !station ||
    !Number.isFinite(modifiedAt) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > maxObject ||
    !/^"[a-fA-F0-9-]+"$/.test(etag)
  ) {
    throw new Error('invalid WIS2 object metadata');
  }
  // The GTS heading only carries DDHHmm. Resolve the month against the
  // nominal cycle nearest the cache timestamp, including New Year.
  const ref = new Date(modifiedAt);
  ref.setUTCHours(Number(match[4]), 0, 0, 0);
  if (Number(match[3]) > ref.getUTCDate()) ref.setUTCMonth(ref.getUTCMonth() - 1, 1);
  ref.setUTCDate(Number(match[3]));
  const referenceAt = ref.getTime();
  if (ref.getUTCDate() !== Number(match[3]) || referenceAt <= now - 7 * DAY || referenceAt > now) return;
  return {
    cache,
    sourceUrl,
    etag,
    size,
    modifiedAt,
    referenceAt,
    wmoId: station.wmoId,
    bulletin,
    bbb: match[5] ?? '',
  };
}

export async function listCache(cache: Cache, now: number, usage: Usage) {
  const root = new URL(roots[cache]);
  const url = new URL(root.origin);
  url.searchParams.set('list-type', '2');
  const objects: Candidate[] = [];
  let pages = 0;
  let rejected = 0;
  for (const suffix of ['K/C/6', 'K/C/7', 'S/C/6', 'S/C/7']) {
    const prefix = root.pathname.slice(1) + core + suffix;
    url.searchParams.set('prefix', prefix);
    url.searchParams.delete('continuation-token');
    for (;;) {
      if (++pages > maxPages) throw new Error('WIS2 list page limit exceeded');
      const xml = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
        await download(url, maxPage, usage),
      );
      if (!xml.trimEnd().endsWith('</ListBucketResult>') || xml.includes('<!')) throw new Error('invalid WIS2 listing');
      const entries = xml.split('<Contents>').slice(1);
      if (String(entries.length) !== field(xml, 'KeyCount')) throw new Error('incomplete WIS2 listing');
      for (const entry of entries) {
        const end = entry.indexOf('</Contents>');
        if (end < 0) throw new Error('truncated WIS2 object');
        const record = entry.slice(0, end);
        const key = field(record, 'Key');
        if (!key.startsWith(prefix)) throw new Error('unexpected S3 object prefix');
        try {
          const item = candidate(
            cache,
            root.origin + '/' + key,
            field(record, 'ETag'),
            Number(field(record, 'Size')),
            Date.parse(field(record, 'LastModified')),
            now,
          );
          if (item) objects.push(item);
        } catch {
          // An unsupported file must not discard the other stations on the same page.
          rejected++;
        }
      }
      const truncated = field(xml, 'IsTruncated');
      if (truncated === 'false') break;
      const token = field(xml, 'NextContinuationToken');
      if (truncated !== 'true' || !token || token.length > 4096) throw new Error('invalid WIS2 continuation');
      url.searchParams.set('continuation-token', token);
    }
  }
  if (rejected) {
    console.warn(JSON.stringify({ operation: 'upper_air.list_rejected', cache, rejected }));
    if (!objects.length) throw new Error('no usable entries in WIS2 listing');
  }
  return objects;
}
