import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import { csv, table } from '../shared/catalog-csv.ts';
import { accessByFormat, type Camera, camera, parseCatalog } from './catalog.ts';
import { pageKey, resortId, type Survey, text, url } from './survey.ts';

// Draft keys join the three review files until the first write assigns permanent IDs.
const id = camera.shape.camera_id.or(z.string().regex(/^new-[a-z0-9-]+$/));
const blank = z.literal('').transform(() => null);
const view = z.strictObject({
  camera_id: id,
  location_ja: text,
  elevation_m: z
    .string()
    .regex(/^-?\d+$/)
    .transform(Number)
    .pipe(camera.shape.elevation_m.unwrap())
    .or(blank),
  status: camera.shape.status,
});
const source = z.strictObject({
  camera_id: id.or(blank),
  resort_id: resortId,
  relation: camera.shape.resorts.element.shape.relation.or(blank),
  media_url: url.or(blank),
  page_url: url.or(blank),
  reported_interval_kind: camera.shape.feeds.element.shape.reported_interval_kind.or(blank),
  note_ja: text.or(blank),
});
const gauge = camera.shape.gauges.element.extend({ camera_id: id, reset_ja: text.or(blank) });

export function readReview(root: string) {
  return {
    views: table(join(root, 'views.csv'), view),
    sources: table(join(root, 'sources.csv'), source),
    gauges: table(join(root, 'gauges.csv'), gauge),
  };
}
export type Review = ReturnType<typeof readReview>;

export function assignIds(review: Review, previous: string[]) {
  const keys = new Set(review.views.map((v) => v.camera_id));
  if (keys.size !== review.views.length) throw Error('Duplicate view ID');
  for (const id of previous) {
    if (!keys.has(id)) throw Error('Retain or retire existing camera: ' + id);
  }
  const drafts = [...keys].filter((key) => key.startsWith('new-')).sort();
  let highest = Math.max(0, ...[...keys].filter((key) => key.startsWith('cam-')).map((key) => Number(key.slice(4))));
  const ids = new Map(drafts.map((key) => [key, 'cam-' + String(++highest).padStart(6, '0')]));
  for (const rows of Object.values(review)) {
    for (const row of rows) {
      if (row.camera_id) {
        if (!keys.has(row.camera_id)) throw Error('Unknown view: ' + row.camera_id);
        row.camera_id = ids.get(row.camera_id) ?? row.camera_id;
      }
    }
  }
  return ids.size;
}

export function buildMaster(review: Review, survey: Survey): Camera[] {
  const views = new Map<string, Camera>();
  for (const v of review.views) {
    if (views.has(v.camera_id)) throw Error('Duplicate view: ' + v.camera_id);
    views.set(v.camera_id, { ...v, resorts: [], feeds: [], gauges: [] });
  }
  const seenMedia = new Set<string>();
  const seenPages = new Set<string>();
  const pageDecisions = new Set<string>();
  for (const s of review.sources) {
    if (Boolean(s.media_url) === Boolean(s.page_url)) throw Error('Specify one source URL: ' + s.resort_id);
    const m = s.media_url ? survey.mediaByUrl.get(s.media_url) : null;
    if (s.media_url) {
      if (!m || m.resort_id !== s.resort_id) throw Error('Unknown resort media: ' + s.media_url);
      if (seenMedia.has(s.media_url)) throw Error('Repeated media decision: ' + s.media_url);
      seenMedia.add(s.media_url);
    }
    // An attribution belongs to a resort/page pair, even when several resorts share a directory.
    const keys = m ? survey.pagesByMedia.get(m.media_url)! : [pageKey(s.resort_id, s.page_url!)];
    const pages: string[] = [];
    for (const key of keys) {
      const page = survey.pages.get(key);
      if (!page) throw Error('Unknown source page: ' + key);
      if (page.resort_id !== s.resort_id) continue;
      if (!m) {
        const decision = s.camera_id + '/' + key;
        if (pageDecisions.has(decision)) throw Error('Repeated page decision: ' + key);
        pageDecisions.add(decision);
      }
      seenPages.add(key);
      pages.push(page.page_url);
    }
    if (!s.camera_id) {
      if (!s.note_ja || s.relation || s.reported_interval_kind) throw Error('Explain held source: ' + s.resort_id);
      continue;
    }
    const c = views.get(s.camera_id);
    if (!c || !s.relation) throw Error('Missing view or relation: ' + s.camera_id);
    let r = c.resorts.find((r) => r.resort_id === s.resort_id);
    if (!r) {
      r = { resort_id: s.resort_id, relation: s.relation, page_urls: [] };
      c.resorts.push(r);
    }
    if (r.relation !== s.relation) throw Error('Conflicting resort relation: ' + s.camera_id);
    for (const page of pages) if (!r.page_urls.includes(page)) r.page_urls.push(page);
    if (m && accessByFormat[m.format] !== 'discovery_only') {
      c.feeds.push({ media_url: m.media_url, reported_interval_kind: s.reported_interval_kind });
    } else if (s.reported_interval_kind) throw Error('Interval without feed: ' + s.camera_id);
  }
  for (const url of survey.mediaByUrl.keys()) if (!seenMedia.has(url)) throw Error('Unreviewed media: ' + url);
  for (const key of survey.pages.keys()) if (!seenPages.has(key)) throw Error('Unreviewed page: ' + key);
  for (const { camera_id, ...g } of review.gauges) {
    const c = views.get(camera_id);
    if (!c) throw Error('Unknown gauge view: ' + camera_id);
    c.gauges.push(g);
  }
  const result = [...views.values()].sort((a, b) => Number(a.camera_id.slice(4)) - Number(b.camera_id.slice(4)));
  // CSV order carries no priority. Keep the master stable when reviewers reorder rows.
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  for (const c of result) {
    c.resorts.sort((a, b) => compare(a.resort_id, b.resort_id));
    for (const r of c.resorts) r.page_urls.sort();
    c.feeds.sort((a, b) => compare(a.media_url, b.media_url));
    c.gauges.sort((a, b) => compare(a.position_ja, b.position_ja));
  }
  return parseCatalog(result, survey);
}

export function reviewFiles(review: Review) {
  return {
    'views.csv': csv(review.views, Object.keys(view.shape)),
    'sources.csv': csv(review.sources, Object.keys(source.shape)),
    'gauges.csv': csv(review.gauges, Object.keys(gauge.shape)),
  };
}

// A flat preview for checking coverage. The JSON retains source and evidence associations.
export function previewFiles(cameras: Camera[], survey: Survey) {
  const resorts = new Map([...survey.pages.values()].map((p) => [p.resort_id, p]));
  const covered = new Set(
    cameras.filter((c) => c.status !== 'retired').flatMap((c) => c.resorts.map((r) => r.resort_id)),
  );
  const index = cameras.map((c) => {
    const places = c.resorts.map((r) => resorts.get(r.resort_id)!);
    const feeds = c.feeds.map((f) => survey.mediaByUrl.get(f.media_url)!);
    return {
      camera_id: c.camera_id,
      status: c.status,
      resort_id: places.map((p) => p.resort_id).join(' | '),
      name_ja: places.map((p) => p.name_ja).join(' | '),
      prefecture_code: places.map((p) => p.prefecture_code).join(' | '),
      relation: c.resorts.map((r) => r.relation).join(' | '),
      location_ja: c.location_ja,
      elevation_m: c.elevation_m,
      gauges: c.gauges.map((g) => g.kind).join(' | '),
      gauge_evidence: c.gauges.map((g) => survey.mediaByUrl.get(g.evidence_media_url)!.gauge_evidence).join(' | '),
      formats: feeds.map((m) => m.format).join(' | '),
      check_results: feeds.map((m) => m.check_result).join(' | '),
      media_urls: feeds.map((m) => m.media_url).join(' | '),
      page_urls: c.resorts.flatMap((r) => r.page_urls).join(' | '),
    };
  });
  const pending = [...survey.pages.values()].filter((p) => !covered.has(p.resort_id));
  return {
    'index.csv': csv(index, Object.keys(index[0] ?? {})),
    'unassigned-resorts.csv': csv(pending, [
      'resort_id',
      'name_ja',
      'prefecture_code',
      'listing_status',
      'page_url',
      'note_ja',
    ]),
  };
}

export function previousIds(path: string) {
  return z
    .array(camera)
    .parse(JSON.parse(readFileSync(path, 'utf8')))
    .map((c) => c.camera_id);
}
