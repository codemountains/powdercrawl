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
  const pageOnly = lookup({ place_id: 'ski-000020' });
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

test('live gauge evidence, unavailable feeds, file gaps and gauge types remain distinct', () => {
  const kiroro = lookup({ place_id: 'ski-000068', lang: 'en' });
  const board = kiroro.cameras.find((c) => c.gauges.length)!;
  assert.equal(board.gauges[0].evidence, 'image');
  assert.equal(board.feeds.find((f) => f.url === board.gauges[0].feedUrl)?.checkResult, 'decoded');
  assert.ok(board.feeds.some((f) => f.checkResult === 'placeholder'));
  assert.match(kiroro.guidance, /thumbnails/);
  assert.match(board.gauges[0].instructions, /reset/);
  const furano = lookup({ place_id: 'ski-000043', lang: 'en' }).cameras.find((c) => c.gauges.length)!;
  assert.equal(furano.gauges.length, 2);
  assert.notEqual(furano.feeds[0].reportedIntervalSeconds, furano.feeds[0].observedGapSeconds);
  assert.match(furano.gauges.find((g) => g.kind === 'snow_depth')!.instructions, /fixed scale/);
  assert.equal(furano.gauges.find((g) => g.kind === 'snow_depth')!.unit, 'm');
  const fresh = furano.gauges.find((g) => g.kind === 'new_snow')!;
  assert.equal(fresh.unit, 'unknown');
  assert.equal(fresh.resetJst, null);
  assert.match(fresh.instructions, /unit.*reset/);
});

test('only resort-specific feeds are shown for disputed views, never static snapshots or channel directories', () => {
  const a = lookup({ place_id: 'ski-000212' }).cameras[0];
  const b = lookup({ place_id: 'ski-000321' }).cameras.find((c) => c.id === a.id)!;
  assert.equal(a.status, 'candidate');
  assert.equal(b.relation, 'unknown');
  assert.equal(a.feeds.length, 1);
  assert.equal(b.feeds.length, 1);
  assert.notEqual(a.feeds[0].url, b.feeds[0].url);
  const myoko = lookup({ place_id: 'ski-000267' });
  assert.ok(myoko.cameras.length > 0);
  for (const c of myoko.cameras) {
    assert.equal(c.feeds.length, 1);
    assert.ok(c.feeds[0].url.endsWith('/images/latest'));
  }
  assert.ok(lookup({ place_id: 'ski-000159' }).cameras.some((c) => c.feeds.some((f) => f.format === 'youtube')));
  const index = lookup({ place_id: 'ski-000003' })
    .cameras.flatMap((c) => c.feeds)
    .find((f) => f.format === 'webp_index')!;
  assert.match(index.instructions, /baseurl/);
  assert.ok(index.url.endsWith('.json'));
});

test('only one current Ishiuchi view serves the two identical streams, retaining both sources', () => {
  const { cameras } = lookup({ place_id: 'ski-000286' });
  const merged = cameras.find((c) => c.id === 'cam-000195')!;
  assert.ok(!cameras.some((c) => c.id === 'cam-000196'));
  assert.equal(merged.feeds.length, 2);
  assert.ok(merged.pages.some((p) => p.url.includes('dai1hutte.com')));
  assert.ok(merged.pages.some((p) => p.url.includes('ishiuchi.or.jp')));
});

test('per-feed warnings distinguish survey problems and the source of update intervals', () => {
  for (const lang of ['ja', 'en']) {
    const feeds = (place_id: string) => lookup({ place_id, lang }).cameras.flatMap((c) => c.feeds);
    const stale = feeds('ski-000001').find((f) => f.checkResult === 'stale')!;
    assert.match(stale.instructions, lang === 'ja' ? /古い画像/ : /stale image/);
    const published = feeds('ski-000001').find((f) => f.reportedIntervalKind === 'image_update')!;
    assert.match(published.instructions, lang === 'ja' ? /公表された画像更新間隔/ : /published image update interval/);
    const gap = feeds('ski-000043').find((f) => f.observedGapSeconds && f.reportedIntervalKind === 'unspecified')!;
    assert.match(gap.instructions, lang === 'ja' ? /周期は未確認/ : /cadence is unconfirmed/);
    const stopped = feeds('ski-000068').find((f) => f.checkResult === 'placeholder')!;
    assert.match(stopped.instructions, lang === 'ja' ? /停止表示/ : /placeholder/);
    const unavailable = feeds('ski-000441').find((f) => f.checkResult === 'empty_response')!;
    assert.match(unavailable.instructions, lang === 'ja' ? /直接取得できず/ : /Direct access failed/);
    const live = feeds('ski-000068').find((f) => f.access === 'watch_page')!;
    assert.match(live.instructions, lang === 'ja' ? /広告.*録画/ : /ads, replays/);
  }
});

test('newly cataloged gauges retain the unit and reset time only when independently confirmed', () => {
  const kamui = lookup({ place_id: 'ski-000021' }).cameras.flatMap((c) => c.gauges);
  assert.equal(kamui[0].unit, 'cm');
  assert.equal(kamui[0].resetJst, null);
  const yakebi = lookup({ place_id: 'ski-000381' }).cameras.flatMap((c) => c.gauges);
  assert.equal(yakebi[0].unit, 'unknown');
  assert.equal(yakebi[0].resetJst, '16時');
  const takino = lookup({ place_id: 'ski-000016' }).cameras[0].feeds[0];
  assert.equal(takino.reportedIntervalKind, 'page_reload');
  assert.match(takino.instructions, /周期は未確認/);
});

test('stream replacements keep the camera ID and exclude ended broadcasts', () => {
  const yokokura = lookup({ place_id: 'ski-000179' }).cameras.find((c) => c.id === 'cam-000105')!;
  assert.deepEqual(
    yokokura.feeds.map((f) => f.url),
    ['https://www.youtube.com/watch?v=vdtv6XdAyr0'],
  );
  const minowa = lookup({ place_id: 'ski-000219' }).cameras;
  assert.deepEqual(
    minowa.map((c) => c.id),
    ['cam-000422'],
  );
  assert.deepEqual(
    minowa[0].feeds.map((f) => f.url),
    ['https://www.youtube.com/watch?v=yN52DlwkD5M'],
  );
});

test('shared official listings keep separate views without republishing directory links', () => {
  const { cameras } = lookup({ place_id: 'ski-000270' });
  assert.deepEqual(
    cameras.map((c) => [c.id, c.relation]),
    [
      ['cam-000184', 'nearby'],
      ['cam-000185', 'on_site'],
    ],
  );
  for (const camera of cameras) {
    assert.equal(camera.status, 'verified');
    assert.deepEqual(
      camera.pages.map((p) => p.url),
      ['https://akr-ski.com/'],
    );
    assert.equal(camera.feeds[0].format, 'jpeg');
  }
});

test('Madarao and Takamagahara exclude listings for cameras at other resorts', () => {
  const madarao = lookup({ place_id: 'ski-000333' }).cameras;
  assert.deepEqual(
    madarao.map((c) => [c.id, ...c.pages.map((p) => p.sourceType)]),
    [
      ['cam-000256', 'official'],
      ['cam-000257', 'official'],
    ],
  );
  const takamagahara = lookup({ place_id: 'ski-000387' }).cameras;
  assert.deepEqual(
    takamagahara.map((c) => c.id),
    ['cam-000321'],
  );
  assert.equal(takamagahara[0].feeds.length, 1);
  assert.ok(takamagahara[0].feeds[0].url.endsWith('/869223040348730/images/latest'));
});

test('Chausuyama and Chikusa keep shared listings only on views without a matching replacement', () => {
  const hosts = (place_id: string) =>
    lookup({ place_id }).cameras.map((c) => c.pages.map((p) => new URL(p.url).hostname));
  const shared = ['ibukiyama1182.sakura.ne.jp'];
  assert.deepEqual(hosts('ski-000412'), [shared, shared, shared, ['live.chausuyama.jp']]);
  assert.deepEqual(hosts('ski-000429'), [['livecam.asia'], ['www.chikusakogen.com']]);
});
