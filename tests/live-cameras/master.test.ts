import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'csv-parse/sync';
import { assignIds, buildMaster, previewFiles, previousIds, readReview } from '../../scripts/live-cameras/master.ts';
import { readSurvey } from '../../scripts/live-cameras/survey.ts';
import { readCatalog } from '../../scripts/ski-resorts/catalog.ts';

const root = 'data/live-cameras';
const path = root + '/master.json';
const survey = readSurvey(root, readCatalog('data/ski-resorts').resorts);
const review = readReview(root);
const master = buildMaster(review, survey);

test('the preview lists each camera once and accounts for every surveyed resort', () => {
  const files = previewFiles(master, survey);
  const index: { camera_id: string }[] = parse(files['index.csv'], { columns: true });
  const held: { resort_id: string }[] = parse(files['unassigned-resorts.csv'], { columns: true });
  assert.deepEqual(
    index.map((row) => row.camera_id),
    master.map((c) => c.camera_id),
  );
  const covered = new Set(
    master.filter((c) => c.status !== 'retired').flatMap((c) => c.resorts.map((r) => r.resort_id)),
  );
  const missing = [...survey.pages.values()].map((p) => p.resort_id).filter((id) => !covered.has(id));
  assert.deepEqual(new Set(held.map((r) => r.resort_id)), new Set(missing));
});

test('retirement keeps the issued ID without counting it as camera coverage', () => {
  const previous = master[0];
  const files = previewFiles([{ ...previous, status: 'retired' }], survey);
  assert.ok(files['index.csv'].includes(previous.camera_id));
  assert.ok(files['unassigned-resorts.csv'].includes(previous.resorts[0].resort_id));
});

test('the committed decisions reproduce the master, independent of review order', () => {
  const rows = structuredClone(review);
  for (const table of Object.values(rows)) table.reverse();
  assert.equal(assignIds(rows, previousIds(path)), 0);
  assert.deepEqual(buildMaster(rows, survey), JSON.parse(readFileSync(path, 'utf8')));
});

test('new IDs follow the largest issued ID and propagate to sources and gauges', () => {
  const { views, sources, gauges } = structuredClone(review);
  const target = gauges[0].camera_id;
  const v = views.find((v) => v.camera_id === target)!;
  const s = sources.find((s) => s.camera_id === target)!;
  const g = gauges[0];
  v.camera_id = s.camera_id = g.camera_id = 'new-summit';
  const retired = { ...v, camera_id: 'cam-000102', status: 'retired' as const };
  const draft = { views: [v, retired], sources: [s], gauges: [g] };
  assert.equal(assignIds(draft, [retired.camera_id]), 1);
  assert.deepEqual([v.camera_id, s.camera_id, g.camera_id], Array(3).fill('cam-000103'));
  assert.equal(assignIds(draft, [retired.camera_id]), 0);
  assert.throws(() => assignIds(draft, ['cam-000101']), /Retain or retire/);
});

test('a source cannot be silently dropped, duplicated, reassigned to another resort or held without a reason', () => {
  const rows = structuredClone(review);
  const source = rows.sources.find((s) => s.media_url)!;
  rows.sources.push(source);
  assert.throws(() => buildMaster(rows, survey), /Repeated media/);
  rows.sources.pop();
  const wrong = { ...source, resort_id: 'ski-999999' };
  assert.throws(() => buildMaster({ ...rows, sources: [wrong] }, survey), /Unknown resort media/);
  rows.sources = rows.sources.filter((s) => s !== source);
  assert.throws(() => buildMaster(rows, survey), /Unreviewed media/);
  const held = { ...source, camera_id: null, relation: null, reported_interval_kind: null, note_ja: null };
  assert.throws(() => buildMaster({ ...rows, sources: [held] }, survey), /Explain held source/);
  const page = review.sources.find((s) => s.page_url && !s.camera_id)!;
  assert.throws(
    () => buildMaster({ ...review, sources: review.sources.filter((s) => s !== page) }, survey),
    /Unreviewed page/,
  );
});

test('Kagura views share listing pages and a reusable summit feed replaces the dated snapshot', () => {
  const kagura = master.filter((c) => c.resorts.some((r) => r.resort_id === 'ski-000008'));
  assert.equal(kagura.length, 3);
  for (const c of kagura) assert.ok(c.resorts[0].page_urls.includes('https://live.monitorbox.jp/site/kagura/'));
  const summit = master.find((c) => c.resorts.some((r) => r.resort_id === 'ski-000402'))!;
  assert.equal(summit.feeds.length, 1);
  assert.ok(summit.feeds[0].media_url.endsWith('/images/latest'));
  assert.ok(summit.resorts[0].page_urls.length);
});

test('multiple transports share a view while directional and gauge views stay separate', () => {
  const resort = (id: string) => master.filter((c) => c.resorts.some((r) => r.resort_id === id));
  const okuibuki = resort('ski-000420');
  assert.equal(okuibuki.length, 2);
  for (const c of okuibuki) {
    assert.deepEqual(c.feeds.map((f) => survey.mediaByUrl.get(f.media_url)!.format).sort(), ['dash', 'hls']);
  }
  const kiroro = resort('ski-000068').find((c) => c.gauges.length)!;
  assert.equal(kiroro.feeds.length, 2);
  assert.equal(survey.mediaByUrl.get(kiroro.gauges[0].evidence_media_url)?.gauge_evidence, 'image');
  assert.equal(resort('ski-000043').find((c) => c.gauges.length)?.gauges.length, 2);
  assert.equal(resort('ski-000002').filter((c) => c.location_ja.includes('エースゴンドラ山頂')).length, 2);
});

function skidayView(id: string) {
  const views = master.filter((c) => c.feeds.some((f) => f.media_url.includes('/' + id + '/')));
  assert.equal(views.length, 1);
  return views[0];
}

test('Daikura and Togakushi share one unresolved SKIDAY view', () => {
  const view = skidayView('869223046912273');
  assert.equal(view.status, 'candidate');
  assert.equal(view.resorts.length, 2);
  assert.ok(view.resorts.every((r) => r.relation === 'unknown'));
});

test('the Pollux camera and its SKIDAY feed belong only to Kandatsu', () => {
  const pollux = skidayView('869223047446412');
  assert.equal(pollux.camera_id, 'cam-000216');
  assert.equal(pollux.status, 'verified');
  assert.deepEqual(
    pollux.resorts.map((r) => [r.resort_id, r.relation]),
    [['ski-000298', 'on_site']],
  );
  assert.equal(pollux.feeds.length, 1);
  assert.equal(survey.mediaByUrl.get(pollux.feeds[0].media_url)!.resort_id, 'ski-000298');
});
