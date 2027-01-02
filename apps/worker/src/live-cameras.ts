import * as z from 'zod';
import index from './live-camera-index.json' with { type: 'json' };

const page = z.object({
  url: z.url(),
  sourceType: z.string(),
  listingStatus: z.enum(['listed', 'candidate']),
  checkedOn: z.iso.date(),
});
const feed = z.object({
  url: z.url(),
  format: z.string(),
  provider: z.string().nullable(),
  access: z.enum(['latest_image', 'weathernews_index', 'stream', 'watch_page', 'channel_live_page', 'embedded_player']),
  checkResult: z.string(),
  checkedOn: z.iso.date(),
  reportedIntervalSeconds: z.int().positive().nullable(),
  reportedIntervalKind: z.enum(['image_update', 'page_reload', 'unspecified']).nullable(),
  intervalSourceUrl: z.url().nullable(),
  observedGapSeconds: z.int().positive().nullable().describe('A past file-time gap, not a guaranteed update interval.'),
  lastFileTimeJst: z.iso
    .datetime({ offset: true })
    .nullable()
    .describe('File time at the survey, not a live capture time.'),
});
const gauge = z.object({
  position: z.string(),
  kind: z.enum(['snow_depth', 'new_snow', 'unknown']),
  unit: z.enum(['cm', 'm', 'unknown']),
  resetJst: z.string().nullable(),
  evidence: z.enum(['image', 'thumbnail']),
  feedUrl: z.url(),
});
export const cameraView = z.object({
  id: z.string(),
  location: z.string(),
  elevationM: z.int().nullable(),
  status: z.enum(['verified', 'candidate']).describe('Identity of the view, independent of stream availability.'),
  relation: z.enum(['on_site', 'nearby', 'unknown']),
  pages: z.array(page),
  feeds: z.array(feed),
  gauges: z.array(gauge),
});
export type CameraView = z.infer<typeof cameraView>;
const views = z.array(cameraView);

export function camerasForResort(resort: string | (typeof index.places)[number]): CameraView[] {
  const place = typeof resort === 'string' ? index.places.find((p) => p.id === resort) : resort;
  return place?.cameraCount ? views.parse(JSON.parse(place.cameras)) : [];
}

// These are survey findings, independent of the identity of the view and its current availability.
export function feedWarning({ checkResult }: CameraView['feeds'][number]) {
  if (checkResult === 'stale' || checkResult === 'placeholder' || checkResult === 'review') return checkResult;
  if (['http_403', 'http_404', 'unreachable', 'not_decoded', 'empty_response'].includes(checkResult))
    return 'unavailable';
}
