import * as z from 'zod';
import { type Media, pageKey, resortId, type Survey, text, url } from './survey.ts';

// These describe how to locate a frame. Availability and freshness need checking at read time.
export const accessByFormat = {
  jpeg: 'latest_image',
  webp_index: 'weathernews_index',
  mjpeg: 'stream',
  hls: 'stream',
  dash: 'stream',
  youtube: 'watch_page',
  youtube_channel: 'channel_live_page',
  player: 'embedded_player',
  jpeg_snapshot: 'discovery_only',
  channel_index: 'discovery_only',
} as const satisfies Record<Media['format'], string>;

const resort = z.strictObject({
  resort_id: resortId,
  relation: z.enum(['on_site', 'nearby', 'unknown']),
  page_urls: z.array(url).min(1),
});
const feed = z.strictObject({
  media_url: url,
  // Qualifies reported_interval_s only. An observed file gap never establishes a schedule.
  reported_interval_kind: z.enum(['image_update', 'page_reload', 'unspecified']).nullable(),
});
const gauge = z.strictObject({
  position_ja: text,
  kind: z.enum(['snow_depth', 'new_snow', 'unknown']),
  unit: z.enum(['cm', 'm', 'unknown']),
  // Preserve seasonal conditions, approximate times and reset windows in local time.
  reset_ja: text.nullable(),
  evidence_media_url: url,
});

// One durable ID per view, assigned during review. A new stream URL does not change the ID.
// Verification concerns the identity of the view, independent of a particular URL's health.
export const camera = z.strictObject({
  camera_id: z.string().regex(/^cam-\d{6,}$/),
  location_ja: text,
  elevation_m: z.int().min(-100).max(4000).nullable(),
  status: z.enum(['candidate', 'verified', 'retired']),
  resorts: z.array(resort).min(1),
  feeds: z.array(feed),
  gauges: z.array(gauge),
});
export type Camera = z.infer<typeof camera>;

// Instructions for the consuming agent. Only the source and the method belong in the catalog.
export const guidance = {
  scene: 'Check the capture time and view. Use consecutive frames to distinguish falling snow from snow on the ground.',
  snow_depth: 'Read the snow surface against the fixed scale. Changes in depth alone do not measure fresh snowfall.',
  new_snow:
    'Confirm the unit and last reset before reporting accumulation. Give the period and never compare across a reset.',
  unknown: 'Describe visible conditions only. Leave amounts unknown when the scale, unit or purpose is unclear.',
} satisfies Record<'scene' | Camera['gauges'][number]['kind'], string>;

function addUnique(keys: Set<string>, key: string) {
  if (keys.has(key)) throw Error('Duplicate key: ' + key);
  keys.add(key);
}

// The catalog contains reviewed associations only. Unassigned pages and URLs remain in the survey.
export function parseCatalog(input: unknown, survey: Survey): Camera[] {
  const cameras = z.array(camera).parse(input);
  const ids = new Set<string>();
  const assigned = new Set<string>();
  for (const c of cameras) {
    addUnique(ids, c.camera_id);
    const resorts = new Set<string>();
    const pages = new Set<string>();
    for (const r of c.resorts) {
      addUnique(resorts, r.resort_id);
      let listed = false;
      for (const url of r.page_urls) {
        const key = pageKey(r.resort_id, url);
        const page = survey.pages.get(key);
        if (!page) throw Error('Unknown resort page: ' + key);
        addUnique(pages, key);
        listed ||= page.listing_status === 'listed';
      }
      if (c.status === 'verified' && (!listed || r.relation === 'unknown'))
        throw Error('Unverified resort association: ' + r.resort_id);
    }
    const feeds = new Set<string>();
    for (const f of c.feeds) {
      addUnique(assigned, f.media_url);
      const m = survey.mediaByUrl.get(f.media_url);
      const sources = survey.pagesByMedia.get(f.media_url);
      if (!m || !sources || ![...sources].some((key) => pages.has(key)))
        throw Error('Missing source for feed: ' + f.media_url);
      if (accessByFormat[m.format] === 'discovery_only') throw Error('Not a reusable feed: ' + f.media_url);
      if ((m.reported_interval_s === null) !== (f.reported_interval_kind === null))
        throw Error('Inconsistent reported interval: ' + f.media_url);
      feeds.add(f.media_url);
    }
    const positions = new Set<string>();
    for (const g of c.gauges) {
      addUnique(positions, g.position_ja);
      const evidence = survey.mediaByUrl.get(g.evidence_media_url)?.gauge_evidence;
      if (!feeds.has(g.evidence_media_url) || (evidence !== 'image' && evidence !== 'thumbnail'))
        throw Error('Missing visual gauge evidence: ' + g.evidence_media_url);
    }
  }
  return cameras;
}
