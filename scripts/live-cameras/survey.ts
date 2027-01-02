import { join } from 'node:path';
import * as z from 'zod';
import { table } from '../shared/catalog-csv.ts';
import type { Resort } from '../ski-resorts/catalog.ts';

export const text = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^=+@-]/);
export const url = z.url({ protocol: /^https?$/ });
export const resortId = z.string().regex(/^ski-\d{6,}$/);
const blank = z.literal('').transform(() => null);
const seconds = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.int().positive())
  .or(blank);
const fileTime = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  .transform((s) => s.replace(' ', 'T') + '+09:00')
  .pipe(z.iso.datetime({ offset: true }))
  .or(blank);

const page = z.strictObject({
  resort_id: resortId,
  name_ja: text,
  prefecture_code: z.string().regex(/^\d{2}$/),
  source_type: z.enum(['official', 'municipal', 'area', 'directory', 'video']),
  listing_status: z.enum(['listed', 'candidate']),
  page_url: url,
  note_ja: text.or(blank),
  checked_on: z.iso.date(),
});

// A check describes the URL on the survey date. A decoded file can still show an old scene.
const media = z.strictObject({
  resort_id: resortId,
  name_ja: text,
  location_ja: text,
  format: z.enum([
    'jpeg',
    'jpeg_snapshot',
    'webp_index',
    'mjpeg',
    'hls',
    'dash',
    'youtube',
    'youtube_channel',
    'channel_index',
    'player',
  ]),
  provider: text.or(blank),
  media_url: url,
  sample_image_url: url.or(blank),
  check_result: z.enum([
    'decoded',
    'thumbnail_only',
    'thumbnail_missing',
    'unverified',
    'review',
    'stale',
    'placeholder',
    'empty_response',
    'not_decoded',
    'http_403',
    'http_404',
    'unreachable',
  ]),
  reported_interval_s: seconds,
  observed_gap_s: seconds,
  first_file_time_jst: fileTime,
  last_file_time_jst: fileTime,
  interval_note_ja: text.or(blank),
  interval_source_url: url.or(blank),
  gauge_evidence: z.enum(['image', 'thumbnail', 'unconfirmed']).or(blank),
  gauge_note_ja: text.or(blank),
  notes_ja: text.or(blank),
  page_url: url,
  checked_on: z.iso.date(),
});
export type Media = z.infer<typeof media>;
const link = z.strictObject({ resort_id: resortId, page_url: url, media_url: url });
export const pageKey = (id: string, pageUrl: string) => id + '/' + pageUrl;

function validateCheck(m: Media) {
  const { first_file_time_jst: first, last_file_time_jst: last, observed_gap_s: gap } = m;
  // An index can cover several gaps. Single-file checks can have only an end time.
  if (
    (first && (!last || first > last)) ||
    (gap && (!first || !last || Date.parse(last) - Date.parse(first) < gap * 1000))
  )
    throw Error('Invalid file time window: ' + m.media_url);
  if (m.reported_interval_s && !m.interval_source_url) throw Error('Missing interval source: ' + m.media_url);
  if (
    Boolean(m.gauge_evidence) !== Boolean(m.gauge_note_ja) ||
    (m.gauge_evidence === 'image' && m.check_result !== 'decoded') ||
    (m.gauge_evidence === 'thumbnail' && m.check_result !== 'thumbnail_only')
  )
    throw Error('Inconsistent gauge evidence: ' + m.media_url);
}

export function readSurvey(root: string, resorts: Pick<Resort, 'resort_id' | 'name_ja' | 'prefecture_code'>[]) {
  const byId = new Map(resorts.map((r) => [r.resort_id, r]));
  const pages = new Map<string, z.infer<typeof page>>();
  for (const p of table(join(root, 'pages.csv'), page)) {
    const key = pageKey(p.resort_id, p.page_url);
    const resort = byId.get(p.resort_id);
    if (!resort || resort.name_ja !== p.name_ja || resort.prefecture_code !== p.prefecture_code)
      throw Error('Unknown or inconsistent resort: ' + p.resort_id);
    if (pages.has(key)) throw Error('Duplicate page: ' + key);
    pages.set(key, p);
  }
  const mediaByUrl = new Map<string, Media>();
  const pagesByMedia = new Map<string, Set<string>>();
  for (const m of table(join(root, 'media.csv'), media)) {
    if (mediaByUrl.has(m.media_url)) throw Error('Duplicate media URL: ' + m.media_url);
    if (byId.get(m.resort_id)?.name_ja !== m.name_ja) throw Error('Inconsistent resort: ' + m.resort_id);
    validateCheck(m);
    mediaByUrl.set(m.media_url, m);
    pagesByMedia.set(m.media_url, new Set());
  }
  // The survey CSV names one representative page. Keep other attributions without duplicating checks.
  const extra = table(join(root, 'additional-pages.csv'), link);
  for (const row of [...mediaByUrl.values(), ...extra]) {
    const key = pageKey(row.resort_id, row.page_url);
    const sources = pagesByMedia.get(row.media_url);
    if (!sources || !pages.has(key)) throw Error('Unknown page or media: ' + key + ' ' + row.media_url);
    if (sources.has(key)) throw Error('Duplicate page/media link: ' + key + ' ' + row.media_url);
    sources.add(key);
  }
  return { pages, mediaByUrl, pagesByMedia };
}

export type Survey = ReturnType<typeof readSurvey>;
