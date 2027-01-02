import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { nearbySnowPath, SnowData } from '@powdercrawl/snow-data/query';
import { camerasForResort } from '../../apps/worker/src/live-cameras';
import { createWebApp } from '../../apps/worker/src/web';

const app = createWebApp();
const origin = 'https://powder.example';

// A resort can have cameras even when no observation stations are within range.
beforeEach((t) => {
  t.mock.method(SnowData.prototype, 'read', async (operation: string) => {
    assert.equal(operation, 'nearby');
    return [];
  });
});

async function page(query: string, prefix = '', suffix = '.md') {
  const response = await app.request(origin + prefix + nearbySnowPath + suffix + '?' + query, {}, { DB: {} });
  assert.equal(response.status, 200, query);
  return response.text();
}

test('both resort views link every listing and feed in HTML and Markdown, including URLs with queries', async () => {
  for (const prefix of ['', '/en']) {
    for (const id of ['ski-000001', 'ski-000068', 'ski-000286', 'ski-000326']) {
      const query = 'place_id=' + id + '&point=base';
      const html = await page(query, prefix, '');
      const md = await page(query, prefix);
      const heading = prefix ? 'Live cameras' : 'ライブカメラ';
      assert.ok(html.includes('href="#live-cameras">' + heading));
      assert.ok(md.includes('## ' + heading));
      assert.ok(md.includes('](' + origin + prefix + nearbySnowPath + '?' + query + '#live-cameras)'));
      const cameras = camerasForResort(id);
      const section = html.match(/<section id="live-cameras">([\s\S]*?)<\/section>/)?.[1];
      assert.ok(section);
      assert.doesNotMatch(section, /<(?:img|iframe|video)\b/);
      const rows = section.match(/<tr><th scope="row">.*?<\/tr>/g) ?? [];
      assert.equal(rows.length, cameras.length);
      for (const [i, camera] of cameras.entries()) {
        const line = md.split('\n').find((text) => text.startsWith('| ' + camera.location + ' '));
        assert.ok(line, camera.location);
        for (const { url } of [...camera.pages, ...camera.feeds]) {
          assert.ok(rows[i].includes('href="' + url.replaceAll('&', '&amp;') + '"'), url);
          assert.ok(line.includes('](' + url + ')'), url);
        }
      }
    }
  }
});

test('only published image updates establish a cadence, and gauge evidence retains its meaning', async () => {
  const karuizawa = await page('place_id=ski-000001');
  assert.match(karuizawa, /\[JPEG\].*1分ごと.*調査時は古い画像/);
  assert.match(karuizawa, /\[公式サイト\].*\[YouTube\]/);
  const takino = await page('place_id=ski-000016');
  assert.match(takino, /更新間隔は未確認/);
  assert.doesNotMatch(takino, /1分ごと|60秒ごと/);
  const furano = await page('q=富良野スキー場', '/en');
  assert.match(furano, /Update interval unknown.*New snow board, Snow depth gauge/);
  assert.doesNotMatch(furano, /15 min|900 s|890 s/);
  assert.match(await page('place_id=ski-000014'), /降雪台（サムネイルで確認）/);
  assert.match(await page('place_id=ski-000333'), /目盛りあり（用途不明）/);
  assert.match(await page('place_id=ski-000068'), /調査時は停止表示.*YouTube.*降雪台/);
});

test('unconfirmed views and listings, page-only cameras and uncataloged resorts remain distinct', async () => {
  assert.match(await page('place_id=ski-000328'), /候補 · スキー場周辺.*（候補）/);
  const kirigamine = await page('place_id=ski-000326');
  assert.match(kirigamine, /スキー場周辺.*\[live\.lcv\.ne\.jp\].*\[DASH\]/);
  assert.doesNotMatch(kirigamine, /livecam\.asia|（候補）/);
  assert.match(await page('place_id=ski-000212', '/en'), /Candidate · Location unconfirmed.*Flagged for review/);
  assert.match(await page('place_id=ski-000020'), /山麓.*\[公式サイト\].*掲載ページで確認.*未確認/);
  const empty = await page('place_id=ski-000269');
  assert.match(empty, /ライブカメラは未登録/);
  assert.doesNotMatch(empty, /#live-cameras|撮影場所/);
  for (const query of ['q=赤倉温泉スキー場', 'place_id=mountain-000465']) {
    assert.doesNotMatch(await page(query), /ライブカメラ|#live-cameras/);
  }
});
