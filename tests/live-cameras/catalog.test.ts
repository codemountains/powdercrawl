import assert from 'node:assert/strict';
import test from 'node:test';
import { type Camera, parseCatalog } from '../../scripts/live-cameras/catalog.ts';
import { type Media, pageKey, readSurvey } from '../../scripts/live-cameras/survey.ts';
import { readCatalog } from '../../scripts/ski-resorts/catalog.ts';

const survey = readSurvey('data/live-cameras', readCatalog('data/ski-resorts').resorts);
const media = [...survey.mediaByUrl.values()];

function example(m: Media): Camera {
  return {
    camera_id: 'cam-000001',
    location_ja: m.location_ja,
    elevation_m: null,
    status: 'candidate',
    resorts: [{ resort_id: m.resort_id, relation: 'unknown', page_urls: [m.page_url] }],
    feeds: [{ media_url: m.media_url, reported_interval_kind: m.reported_interval_s ? 'unspecified' : null }],
    gauges: [],
  };
}

test('the survey retains additional attributions, unresolved pages and distinct update evidence', () => {
  const sources = [...survey.pagesByMedia.values()];
  assert.ok(sources.some((keys) => keys.size > 1));
  assert.ok(new Set(sources.flatMap((keys) => [...keys])).size < survey.pages.size);
  const index = media.find((m) => m.format === 'webp_index' && m.observed_gap_s)!;
  assert.equal(index.reported_interval_s, null);
  assert.match(index.last_file_time_jst!, /\+09:00$/);
  assert.ok(
    Date.parse(index.last_file_time_jst!) - Date.parse(index.first_file_time_jst!) > index.observed_gap_s! * 1000,
  );
});

test('one view supports multiple transports and a page-only entry', () => {
  const feeds = media.filter((m) => m.resort_id === 'ski-000420' && m.location_ja === 'ゲレンデ全景');
  const c = example(feeds[0]);
  c.feeds = feeds.map((m) => ({ media_url: m.media_url, reported_interval_kind: null }));
  assert.deepEqual(new Set(feeds.map((m) => m.format)), new Set(['hls', 'dash']));
  assert.deepEqual(parseCatalog([c], survey), [c]);
  assert.doesNotThrow(() => parseCatalog([{ ...c, feeds: [] }], survey));
  assert.throws(() => parseCatalog([c, c], survey), /Duplicate key: cam-/);
  assert.throws(() => parseCatalog([c, { ...c, camera_id: 'cam-000002' }], survey), /Duplicate key: https/);
});

test('Furano has two scales in one image and a file gap distinct from its reported interval', () => {
  const m = media.find((m) => m.resort_id === 'ski-000043' && m.gauge_evidence === 'image')!;
  assert.equal(m.reported_interval_s, 900);
  assert.equal(m.observed_gap_s, 890);
  const c = example(m);
  c.status = 'verified';
  c.resorts[0].relation = 'on_site';
  c.gauges = ['山頂の目盛り', '手前の目盛り板'].map((position_ja) => ({
    position_ja,
    kind: 'unknown',
    unit: 'unknown',
    reset_ja: null,
    evidence_media_url: m.media_url,
  }));
  assert.deepEqual(parseCatalog([c], survey), [c]);
  c.feeds[0].reported_interval_kind = null;
  assert.throws(() => parseCatalog([c], survey), /reported interval/);
});

test('a thumbnail supports a gauge association only on that feed, independently of a placeholder', () => {
  const feeds = media.filter((m) => m.resort_id === 'ski-000068' && m.gauge_evidence);
  const verified = feeds.find((m) => m.gauge_evidence === 'image')!;
  const thumbnail: Media = { ...verified, gauge_evidence: 'thumbnail', check_result: 'thumbnail_only' };
  const subset = { ...survey, mediaByUrl: new Map(survey.mediaByUrl).set(thumbnail.media_url, thumbnail) };
  const placeholder = feeds.find((m) => m.check_result === 'placeholder')!;
  const c = example(thumbnail);
  c.feeds.push({ media_url: placeholder.media_url, reported_interval_kind: null });
  c.gauges.push({
    position_ja: '降雪台',
    kind: 'new_snow',
    unit: 'cm',
    reset_ja: '毎日17時',
    evidence_media_url: thumbnail.media_url,
  });
  assert.deepEqual(parseCatalog([c], subset), [c]);
  c.gauges[0].evidence_media_url = placeholder.media_url;
  assert.throws(() => parseCatalog([c], subset), /visual gauge evidence/);
  c.gauges[0].evidence_media_url = media.find(
    (m) => m.gauge_evidence === 'image' && m.resort_id !== thumbnail.resort_id,
  )!.media_url;
  assert.throws(() => parseCatalog([c], subset), /visual gauge evidence/);
});

test('an archive frame or a channel directory cannot be used as a reusable feed', () => {
  for (const format of ['jpeg_snapshot', 'channel_index']) {
    const m = media.find((m) => m.format === format)!;
    assert.throws(() => parseCatalog([example(m)], survey), /reusable feed/);
  }
});

test('an unconfirmed page, unrelated feed or analysis result cannot verify a camera', () => {
  const m = media.find((m) => survey.pages.get(pageKey(m.resort_id, m.page_url))?.listing_status === 'candidate')!;
  const c = example(m);
  c.resorts[0].relation = 'nearby';
  assert.throws(() => parseCatalog([{ ...c, status: 'verified' }], survey), /Unverified resort/);
  assert.throws(() => parseCatalog([{ ...c, snowfall_cm: 20 }], survey), /snowfall_cm/);
  c.feeds = example(media.find((other) => other.resort_id !== m.resort_id)!).feeds;
  assert.throws(() => parseCatalog([c], survey), /Missing source/);
  c.resorts[0].page_urls = ['https://example.org/missing'];
  assert.throws(() => parseCatalog([c], survey), /Unknown resort page/);
});
