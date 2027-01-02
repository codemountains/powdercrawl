import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { areaByName, normalizeAreaInput } from '@powdercrawl/snow-data/stations/regions';
import { accessByFormat, guidance, parseCatalog } from '../live-cameras/catalog.ts';
import { pageKey, readSurvey } from '../live-cameras/survey.ts';
import { prefectures } from '../shared/prefectures.ts';
import { readCatalog } from '../ski-resorts/catalog.ts';

const data = new URL('../../data/', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, data), 'utf8'));
const municipalities = read('ski-resorts/municipalities.json');
const { resorts } = readCatalog(fileURLToPath(new URL('ski-resorts/', data)));
const survey = readSurvey(fileURLToPath(new URL('live-cameras/', data)), resorts);
const views = parseCatalog(read('live-cameras/master.json'), survey);
const byResort = new Map(resorts.map((r) => [r.resort_id, []]));

// Area names can refer to several resorts. Keep their membership independent of camera availability.
const aliases = new Map();
for (const { names, resort_ids: ids } of read('live-cameras/aliases.json')) {
  if (!names.length || !ids.length || new Set(ids).size !== ids.length) throw Error('Invalid camera search aliases');
  for (const id of ids) {
    if (!byResort.has(id)) throw Error('Unknown resort in camera search aliases: ' + id);
  }
  for (const name of names) {
    const key = normalizeAreaInput(name).replaceAll(' ', '');
    if (!key || aliases.has(key)) throw Error('Empty or duplicate camera search alias: ' + name);
    aliases.set(key, ids);
  }
}

for (const c of views) {
  if (c.status === 'retired') continue;
  for (const r of c.resorts) {
    const pages = r.page_urls.map((url) => {
      const p = survey.pages.get(pageKey(r.resort_id, url));
      return { url, sourceType: p.source_type, listingStatus: p.listing_status, checkedOn: p.checked_on };
    });
    // A disputed camera can have attributions at two resorts. Never carry the other site's feeds across.
    const feeds = c.feeds.flatMap((f) => {
      const m = survey.mediaByUrl.get(f.media_url);
      if (m.resort_id !== r.resort_id) return [];
      return [
        {
          url: m.media_url,
          format: m.format,
          provider: m.provider,
          access: accessByFormat[m.format],
          checkedOn: m.checked_on,
          checkResult: m.check_result,
          reportedIntervalSeconds: m.reported_interval_s,
          reportedIntervalKind: f.reported_interval_kind,
          intervalSourceUrl: m.interval_source_url,
          observedGapSeconds: m.observed_gap_s,
          lastFileTimeJst: m.last_file_time_jst,
        },
      ];
    });
    const gauges = c.gauges
      .filter((g) => feeds.some((f) => f.url === g.evidence_media_url))
      .map((g) => ({
        kind: g.kind,
        position: g.position_ja,
        unit: g.unit,
        resetJst: g.reset_ja,
        evidence: survey.mediaByUrl.get(g.evidence_media_url).gauge_evidence,
        feedUrl: g.evidence_media_url,
      }));
    byResort.get(r.resort_id).push({
      id: c.camera_id,
      location: c.location_ja,
      elevationM: c.elevation_m,
      status: c.status,
      relation: r.relation,
      pages,
      feeds,
      gauges,
    });
  }
}

// Search the full resort roster, including namesakes without cameras or published coordinates.
// Parse only the selected resort's camera list at request time.
const places = resorts.map((r) => {
  const prefecture = areaByName(prefectures[Number(r.prefecture_code) - 1]);
  const municipality = municipalities[r.municipality_code];
  if (!prefecture || !municipality) throw Error('Missing resort location: ' + r.resort_id);
  const cameras = byResort.get(r.resort_id);
  return {
    id: r.resort_id,
    name: r.name_ja,
    key: normalizeAreaInput(r.name_ja),
    ja: prefecture.ja + municipality,
    en: municipality + ', ' + prefecture.en,
    cameraCount: cameras.length,
    cameras: JSON.stringify(cameras),
  };
});
const output = new URL('../../apps/worker/src/mcp/live-camera-index.json', import.meta.url);
const content = JSON.stringify({ places, aliases: Object.fromEntries(aliases), guidance });
if (!existsSync(output) || readFileSync(output, 'utf8') !== content) writeFileSync(output, content);
