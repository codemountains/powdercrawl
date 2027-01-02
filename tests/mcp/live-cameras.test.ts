import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cameraResult, cameraSelection, liveCameras } from '../../apps/worker/src/mcp/live-cameras';
import type { Camera } from '../../scripts/live-cameras/catalog.ts';
import { readCatalog } from '../../scripts/ski-resorts/catalog.ts';

const lookup = (args: object) => cameraResult.parse(liveCameras(cameraSelection.parse(args)));

test('all resorts resolve by ID, including those without public coordinates, and all current views are indexed', () => {
  const master: Camera[] = JSON.parse(readFileSync('data/live-cameras/master.json', 'utf8'));
  for (const { resort_id, name_ja } of readCatalog('data/ski-resorts').resorts) {
    const actual = lookup({ place_id: resort_id });
    assert.equal(actual.place?.name, name_ja);
    const expected = master.filter((v) => v.status !== 'retired' && v.resorts.some((r) => r.resort_id === resort_id));
    assert.deepEqual(
      actual.cameras.map((v) => v.id),
      expected.map((v) => v.camera_id),
      resort_id,
    );
    assert.equal(actual.status, expected.length ? 'cameras' : 'no_cameras');
    for (const c of actual.cameras) {
      assert.ok(c.pages.length > 0);
      for (const g of c.gauges) assert.ok(c.feeds.some((f) => f.url === g.feedUrl));
    }
  }
  const pageOnly = lookup({ query: '八雲町営スキー場' });
  assert.equal(pageOnly.cameras[0].feeds.length, 0);
  assert.match(pageOnly.cameras[0].pages[0].url, /^https?:/);
});

test('a namesake without cameras still requires disambiguation, and partial matches paginate', () => {
  const found = lookup({ query: '赤倉温泉スキー場' });
  assert.equal(found.status, 'candidates');
  assert.equal(found.cameras.length, 0);
  assert.deepEqual(
    found.candidates.map((c) => c.id),
    ['ski-000199', 'ski-000269'],
  );
  assert.notEqual(found.candidates[0].location, found.candidates[1].location);
  assert.equal(lookup({ place_id: 'ski-000269' }).status, 'no_cameras');
  assert.equal(lookup({ place_id: 'ski-999999' }).status, 'not_found');
  assert.equal(lookup({ query: '存在しないスキー場XYZ' }).status, 'not_found');
  const first = lookup({ query: '山' });
  const next = lookup({ query: '山', offset: first.candidates.length });
  assert.ok(next.candidates.length && next.candidateTotal === first.candidateTotal);
  assert.ok(!next.candidates.some((c) => first.candidates.some((f) => c.id === f.id)));
});

test('Hakuba area aliases return each resort once and keep partial name searches local to the official names', () => {
  const area = lookup({ query: '白馬' });
  const ids = [330, 331, 357, 358, 359, 360, 361, 362, 363, 364].map((n) => 'ski-000' + n);
  assert.equal(area.status, 'candidates');
  assert.equal(area.candidateTotal, ids.length);
  assert.deepEqual(
    area.candidates.map((c) => c.id),
    ids,
  );
  for (const query of ['ＨＡＫＵＢＡ　ＶＡＬＬＥＹ', 'ハクバ', 'Hakuba', '白馬バレー']) {
    const page = lookup({ query, offset: 3 });
    assert.equal(page.candidateTotal, ids.length);
    assert.deepEqual(page.candidates, area.candidates.slice(3));
  }
  assert.deepEqual(lookup({ query: '白馬村' }).candidates, area.candidates.slice(2, 7));
  assert.equal(lookup({ query: 'valley' }).status, 'not_found');
  assert.ok(lookup({ query: '白' }).candidates.every((c) => c.name.includes('白')));
});

test('resort aliases lead to the same views as the registered name via place_id', () => {
  for (const [query, id] of [
    ['栂池', 'ski-000362'],
    ['栂池高原スキー場', 'ski-000362'],
    ['白馬４７', 'ski-000357'],
    ['Hakuba 47', 'ski-000357'],
    ['Hakuba Goryu', 'ski-000359'],
  ]) {
    const result = lookup({ query });
    assert.equal(result.status, 'candidates', query);
    assert.deepEqual(
      result.candidates.map((c) => c.id),
      [id],
    );
    const resort = lookup({ place_id: id });
    assert.deepEqual(resort.place, result.candidates[0]);
    assert.deepEqual(lookup({ query: result.candidates[0].name }).cameras, resort.cameras);
  }
});

test('stills prioritize the frame timestamp and warn against treating HTTP updates as new observations', () => {
  for (const place_id of ['ski-000362', 'ski-000330']) {
    for (const lang of ['ja', 'en']) {
      const result = lookup({ place_id, lang });
      assert.match(result.guidance, /Last-Modified/);
      assert.match(result.guidance, lang === 'ja' ? /同じ画像.*現況は不明/ : /repeated frames.*unknown/);
      const stills = result.cameras
        .flatMap((c) => c.feeds)
        .filter((f) => ['latest_image', 'weathernews_index'].includes(f.access));
      assert.ok(stills.length > 0);
      for (const f of stills)
        assert.match(f.instructions, lang === 'ja' ? /画像内の撮影日時/ : /time shown in the image/);
    }
  }
});

test('thumbnail evidence, unavailable feeds, file gaps and gauge types remain distinct', () => {
  const kiroro = lookup({ place_id: 'ski-000068', lang: 'en' });
  const board = kiroro.cameras.find((c) => c.gauges.length)!;
  assert.equal(board.gauges[0].evidence, 'thumbnail');
  assert.equal(board.feeds.find((f) => f.url === board.gauges[0].feedUrl)?.checkResult, 'thumbnail_only');
  assert.ok(board.feeds.some((f) => f.checkResult === 'placeholder'));
  assert.match(kiroro.guidance, /thumbnails/);
  assert.match(board.gauges[0].instructions, /reset/);
  const furano = lookup({ place_id: 'ski-000043', lang: 'en' }).cameras.find((c) => c.gauges.length)!;
  assert.equal(furano.gauges.length, 2);
  assert.notEqual(furano.feeds[0].reportedIntervalSeconds, furano.feeds[0].observedGapSeconds);
  assert.match(furano.gauges.find((g) => g.kind === 'snow_depth')!.instructions, /fixed scale/);
  assert.match(furano.gauges.find((g) => g.kind === 'unknown')!.instructions, /unknown/);
});

test('only resort-specific feeds are shown for disputed views, never static snapshots or channel directories', () => {
  const a = lookup({ place_id: 'ski-000212' }).cameras[0];
  const b = lookup({ place_id: 'ski-000321' }).cameras.find((c) => c.id === a.id)!;
  assert.equal(a.status, 'candidate');
  assert.equal(b.relation, 'unknown');
  assert.equal(a.feeds.length, 1);
  assert.equal(b.feeds.length, 1);
  assert.notEqual(a.feeds[0].url, b.feeds[0].url);
  assert.ok(lookup({ place_id: 'ski-000267' }).cameras.every((c) => !c.feeds.length));
  assert.equal(lookup({ place_id: 'ski-000159' }).status, 'no_cameras');
  const index = lookup({ place_id: 'ski-000003' })
    .cameras.flatMap((c) => c.feeds)
    .find((f) => f.format === 'webp_index')!;
  assert.match(index.instructions, /baseurl/);
  assert.ok(index.url.endsWith('.json'));
});
