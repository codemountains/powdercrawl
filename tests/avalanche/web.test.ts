import assert from 'node:assert/strict';
import test from 'node:test';
import { nearbySnowPath, resolvePlace, SnowData } from '@powdercrawl/snow-data/query';
import { createWebApp } from '../../apps/worker/src/web';
import { avalancheEnv } from '../support/avalanche';

const now = Date.parse('2026-12-25T21:59:00+09:00');
const origin = 'https://powder.example';
const app = createWebApp();
const query = (path: string, env = avalancheEnv(now), headers: Record<string, string> = {}) =>
  app.request(origin + path, { headers }, env);

test('only enabled pages advertise avalanche information in the home search and public guides', async () => {
  const env = avalancheEnv(now);
  for (const prefix of ['', '/en']) {
    for (const path of ['/', '/docs', '/methodology']) {
      for (const ext of ['', '.md']) {
        const url = prefix + path + ext;
        const html = await (await query(url)).text();
        const content = html.replace(/<header\b[\s\S]*?<\/header>/, '');
        assert.ok(content.includes(prefix + '/avalanche'), url);
        if (!ext) {
          const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0] ?? '';
          const link = `<a href="${prefix}/avalanche">${prefix ? 'Avalanche info' : '雪崩情報'}</a>`;
          assert.equal(header.split(link).length - 1, 2, 'desktop and mobile navigation');
        }
        if (path === '/methodology') assert.ok(html.includes(prefix ? '22:00 JST' : '22時'));
        if (path === '/docs') {
          assert.ok(html.includes('MCP Apps'));
          const webOnly = await (await query(url, { ...env, AVALANCHE_APP_ENABLED: 'false' })).text();
          assert.ok(webOnly.includes(prefix + '/avalanche'));
          assert.ok(!webOnly.includes('MCP Apps'));
        }
        const disabled = await (await query(url, { ...env, AVALANCHE_WEB_ENABLED: 'false' })).text();
        assert.ok(!disabled.includes('/avalanche'), url);
        if (path === '/docs') {
          const bulletin = prefix ? 'backcountry avalanche bulletins from' : '山岳域の雪崩情報も確認できます';
          assert.ok(content.includes(bulletin), url);
          assert.ok(!disabled.includes(bulletin), url);
        }
      }
    }
  }
});

test('nearby snow links only approved locations and keeps the selected resort point', async (t) => {
  const env = { ...avalancheEnv(now), FORECAST_ENABLED: 'true' };
  t.mock.method(SnowData.prototype, 'nearbySnow', async ({ placeId, point }) => {
    const place = resolvePlace(placeId, 'ja', point);
    const url = origin + nearbySnowPath + '?place_id=' + place.id;
    return {
      place: { ...place, url },
      rows: [],
      radiusKm: 20,
      hours: 24,
      total: 0,
      suggestedRadiusKm: null,
      source: origin,
      url,
    };
  });
  for (const prefix of ['', '/en']) {
    for (const ext of ['', '.md']) {
      const path = prefix + nearbySnowPath + ext + '?place_id=';
      const mountain = await (await query(path + 'mountain-000465', env)).text();
      assert.ok(mountain.includes(prefix + '/avalanche?place_id=mountain-000465'));
      assert.ok(mountain.includes(prefix + '/forecast?place_id=mountain-000465'));
      const resort = path + 'ski-000008&point=base';
      const approved = await (await query(resort, env)).text();
      assert.ok(approved.includes(prefix + '/avalanche?place_id=ski-000008' + (ext ? '&' : '&amp;') + 'point=base'));
      const unapproved = await (await query(resort, { ...env, AVALANCHE_RESORT_IDS: 'ski-000360' })).text();
      assert.doesNotMatch(unapproved.replace(/<header\b[\s\S]*?<\/header>/, ''), /\/avalanche/);
      assert.ok(unapproved.includes(prefix + '/forecast?place_id=ski-000008'));
      const disabled = await (await query(path + 'mountain-000465', { ...env, AVALANCHE_WEB_ENABLED: 'false' })).text();
      assert.doesNotMatch(disabled, /\/avalanche/);
    }
  }
});

test('disabled avalanche pages never fetch data in either language or format', async () => {
  let calls = 0;
  const env = {
    AVALANCHE_WEB_ENABLED: 'false',
    HEARTBEAT: {
      avalanche: () => {
        calls++;
      },
    },
  };
  for (const path of [
    '/avalanche',
    '/en/avalanche.md',
    '/ja/avalanche?region=demo',
    '/avalanche.md?latitude=35&longitude=135',
  ]) {
    assert.equal((await query(path, env)).status, 404);
  }
  assert.equal(calls, 0);
});

test('only active HTML shows JAN ratings, labels, notices, credits, links and timestamps', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const lang of ['ja', 'en']) {
    const ja = lang === 'ja';
    const path = (ja ? '' : '/en') + '/avalanche';
    const home = await (await query(path)).text();
    if (ja) {
      assert.ok(home.includes('<h1>雪崩情報</h1>'));
      assert.ok(home.includes('日本雪崩ネットワーク（JAN）が発表する雪崩情報を地域ごとに確認できます。'));
    }
    assert.ok(home.includes(origin + path + '?region=demo'));
    for (const name of ['query', 'region', 'latitude', 'longitude']) assert.ok(home.includes('name="' + name + '"'));
    assert.doesNotMatch(home, /#f7941e|jan-current/);
    const current = await query(path + '?query=白馬岳', avalancheEnv(now), { 'if-none-match': '*' });
    assert.equal(current.status, 200);
    assert.equal(current.headers.get('cache-control'), 'no-store');
    assert.equal(current.headers.get('referrer-policy'), 'no-referrer');
    assert.match(current.headers.get('x-robots-tag')!, /noindex/);
    assert.equal(current.headers.get('etag'), null);
    const html = await current.text();
    assert.ok(html.includes('白馬岳'));
    assert.ok(html.includes(ja ? 'テスト山域' : 'Test Range'));
    assert.ok(html.includes(ja ? '日本雪崩ネットワーク（JAN）' : 'Japan Avalanche Network (JAN)'));
    assert.ok(html.includes('2026-12-25 07:00:00 JST'));
    assert.ok(html.includes('22:00 JST'));
    for (const [label, english] of [
      ['アルパイン', 'Alpine'],
      ['森林限界', 'Treeline'],
      ['森林帯', 'Below Treeline'],
    ]) {
      assert.ok(html.includes(ja ? `${label} <span lang="en">${english}</span>` : `<th scope="row">${english}</th>`));
    }
    assert.ok(html.includes(ja ? 'バックカントリー' : 'backcountry'));
    assert.ok(html.includes(ja ? 'スキー場内' : 'inside ski resorts'));
    assert.ok(html.includes(ja ? '予測・保証' : 'predict or guarantee'));
    assert.ok(html.includes(ja ? '雪崩情報の一部' : 'only part of'));
    assert.ok(html.includes('href="https://nadare.jp/example/' + lang + '"'));
    assert.match(html, /<div hidden id="jan-current"/);
    assert.match(html, /<noscript><a href=/);
    assert.match(html, /background:#f7941e">3<\/b>(警戒|Considerable)/);
    assert.match(html, /background:#50b848">1<\/b>(低い|Low)/);
    assert.match(html, /background:#ffffff"><\/b>(評価なし|No Rating)/);
    assert.doesNotMatch(html, /"@type":"Dataset"|編集・加工/);
  }
});

test('the card anchor survives expiry and link previews identify only the resolved region', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const [path, region] of [
    ['/avalanche', 'テスト山域'],
    ['/en/avalanche', 'Test Range'],
  ]) {
    const preview = async (params: string) => {
      const html = await (await query(path + params)).text();
      assert.equal(html.match(/id="avalanche-card"/g)?.length, 1);
      assert.ok(html.includes(`<link rel="canonical" href="${origin + path}">`));
      return html.match(/<meta property="og:[^>]*>/g)?.join('\n') ?? '';
    };
    t.mock.timers.setTime(now);
    const home = await preview('');
    assert.doesNotMatch(home, /テスト山域|Test Range/);
    assert.equal(await preview('?latitude=36.7&longitude=137.5'), home);
    const regionPreview = await preview('?region=demo');
    for (const field of ['title', 'description']) {
      assert.match(regionPreview, new RegExp(`og:${field}" content="[^"]*${region}`));
    }
    assert.ok(regionPreview.includes(`property="og:url" content="${origin + path}?region=demo"`));
    assert.doesNotMatch(regionPreview, /07:00|22:00|2026-12-25|警戒|Considerable|#f7941e|nadare\.jp/);
    assert.equal(await preview('?latitude=36.7&longitude=137.75'), regionPreview);
    assert.equal(await preview('?query=白馬岳'), regionPreview);
    t.mock.timers.tick(60_000);
    assert.equal(await preview('?region=demo'), regionPreview);
  }
});

test('expired ratings and data failures are never treated as No Rating', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: now + 60000 });
  const path = '/en/avalanche?region=demo';
  const expired = await query(path);
  assert.equal(expired.status, 200);
  const html = await expired.text();
  assert.ok(html.includes('No current bulletin.'));
  assert.doesNotMatch(html, /No Rating|jan-current|#f7941e|nadare.jp\/example/);
  const broken = await query(path, { AVALANCHE_WEB_ENABLED: 'true', HEARTBEAT: { avalanche: async () => null } });
  assert.equal(broken.status, 503);
  const error = await broken.text();
  assert.match(error, /Could not retrieve avalanche information/);
  assert.doesNotMatch(error, /No Rating|No current bulletin|jan-current|#f7941e/);
});

test('Markdown offers the regional Web link without ratings or the input coordinates', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const path of ['/avalanche.md', '/en/avalanche']) {
    const response = await query(
      path + '?latitude=36.7&longitude=137.75',
      avalancheEnv(now),
      path.endsWith('.md') ? {} : { accept: 'text/markdown' },
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type')!, /^text\/markdown/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const md = await response.text();
    assert.ok(md.includes(origin + path.replace('.md', '') + '?region=demo'));
    assert.doesNotMatch(md, /36\.7|137\.75|#f7941e|警戒|Considerable|nadare.jp\/example/);
  }
});

test('location selection handles candidates, resort points, ambiguous borders and outside coverage', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const page = async (params: string) => (await query('/en/avalanche?' + params)).text();
  assert.match(await page('query=白馬'), /Choose a location/);
  assert.match(await page('place_id=ski-000008'), /place_id=ski-000008&amp;point=base/);
  assert.match(await page('place_id=ski-000008&point=base'), /place_id=ski-000008&amp;point=upper/);
  assert.match(await page('latitude=0&longitude=0'), /outside the bulletin regions/);
  const boundary = await page('latitude=36.7&longitude=137.5');
  assert.match(boundary, /Check the bulletin region/);
  assert.match(boundary, /region=demo/);
  assert.doesNotMatch(boundary, /jan-current/);
});

test('invalid queries are not echoed, user-provided names are escaped', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const url of ['region=demo&region=private', 'region=demo&query=private', 'latitude=12&longitude=private']) {
    const res = await query('/avalanche?' + url);
    assert.equal(res.status, 400);
    assert.doesNotMatch(await res.text(), /private/);
  }
  const html = await (await query('/avalanche?query=' + encodeURIComponent('"><script>bad()</script>'))).text();
  assert.doesNotMatch(html, /<script>bad/);
});

test('discovery and terms separate the current display from reusable observations', async () => {
  const env = avalancheEnv(now);
  const robots = await (await query('/robots.txt', env)).text();
  for (const prefix of ['', '/ja', '/en']) assert.ok(robots.includes('Disallow: ' + prefix + '/avalanche'));
  assert.match(await (await query('/en/terms', env)).text(), /ratings are for viewing only/);
  assert.match(await (await query('/llms.txt', env)).text(), /show_avalanche_danger/);
  env.AVALANCHE_APP_ENABLED = 'false';
  const webOnly = await (await query('/llms.txt', env)).text();
  assert.ok(webOnly.includes('/en/avalanche'));
  assert.doesNotMatch(webOnly, /show_avalanche_danger/);
  env.AVALANCHE_WEB_ENABLED = 'false';
  for (const path of ['/llms.txt', '/robots.txt', '/en/terms']) {
    assert.doesNotMatch(await (await query(path, env)).text(), /\/avalanche|ratings are for viewing only/);
  }
});
