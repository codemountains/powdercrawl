import assert from 'node:assert/strict';
import test from 'node:test';
import { listPlaces, placeDirectory, resolvePlace, SnowData, type Station } from '@powdercrawl/snow-data/query';
import { areaByName } from '@powdercrawl/snow-data/stations/regions';
import { createWebApp } from '../../apps/worker/src/web';
import { elevationBand } from '../../apps/worker/src/web/pages/places';

const origin = 'https://powder.example';
const app = createWebApp();
// The lists come from the bundled catalog, so any D1 access fails these tests.
const get = (path: string) => app.request(origin + path, {}, { DB: {} });
const body = async (path: string) => {
  const response = await get(path);
  assert.equal(response.status, 200, path);
  return response.text();
};
const placeIds = (html: string) => Array.from(html.matchAll(/\?place_id=([a-z]+-\d+)/g), ([, id]) => id!);
/** The other cells of each row in a Markdown list, by the ID in the second column. */
function listRows(markdown: string) {
  // Claude Code reads the first 100,000 characters of a page.
  assert.ok(markdown.length < 100_000, markdown.split('\n')[0] + ': ' + markdown.length);
  return new Map(
    Array.from(markdown.matchAll(/^\| (.+?) \| ([a-z]+-\d+) \| (.+) \|$/gm), ([, name, id, details]) => [
      id!,
      [name!, ...details!.split(' | ')],
    ]),
  );
}

const hakuba: Station = {
  id: '48141',
  name: '白馬',
  nameEn: 'Hakuba',
  kana: 'ハクバ',
  address: '白馬村',
  prefecture: '長野県',
  prefectureId: 'nagano',
  region: '中部地方',
  regionId: 'chubu',
  latitude: 36.7,
  longitude: 137.86,
  elevation: 703,
  elements: ['snow_depth', 'temperature'],
  url: origin + '/stations/48141',
};

/** The cells of a place's row in an HTML table, as a reader sees them. */
function row(html: string, id: string) {
  const markup = html.match(/<tr>[\s\S]*?<\/tr>/g)?.find((candidate) => candidate.includes('place_id=' + id + '"'));
  assert.ok(markup, id);
  return Array.from(markup.matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/g), ([, cell]) =>
    cell!.replace(/<[^>]+>/g, '').trim(),
  );
}

test('the ski resort list links every resort to nearby snow from the section of its prefecture', async () => {
  const { total, prefectures } = placeDirectory('ski_resort');
  for (const [prefix, lang] of [
    ['', 'ja'],
    ['/en', 'en'],
  ] as const) {
    const html = await body(prefix + '/ski-resorts');
    const sections = new Map(
      Array.from(html.matchAll(/<section id="([a-z]+)">([\s\S]*?)<\/section>/g), ([, id, section]) => [id!, section!]),
    );
    const chooser = sections.get('areas');
    assert.ok(chooser);
    for (const { id, count } of prefectures) {
      assert.ok(chooser.includes(`<a href="${prefix}/ski-resorts#${id}">${areaByName(id)![lang]}</a> ${count}`), id);
      assert.equal(placeIds(sections.get(id) ?? '').length, count, id);
    }
    assert.equal(new Set(placeIds(html)).size, total);
    // Following thousands of these links would make a crawler read D1 for each one.
    assert.ok(html.includes(`<a href="${prefix}/observations/nearby-snow?place_id=ski-000360" rel="nofollow">`));
    const [upper, base] = (['upper', 'base'] as const).map((point) => resolvePlace('ski-000360', lang, point));
    assert.ok(upper && base && upper.elevation !== base.elevation);
    const happo = ['白馬八方尾根スキー場', '白馬村', upper.elevation + ' m', base.elevation + ' m'];
    assert.deepEqual(row(sections.get('nagano')!, 'ski-000360'), happo);

    const listed = listRows(await body(prefix + '/ski-resorts.md'));
    assert.deepEqual([...listed.keys()], placeIds(html));
    assert.deepEqual(listed.get('ski-000360'), happo);
  }
});

test('mountains open by prefecture, each listing all of its mountains from the highest on one page', async () => {
  const { prefectures } = placeDirectory('mountain');
  for (const prefix of ['', '/en']) {
    const chooser = await body(prefix + '/mountains');
    assert.deepEqual(placeIds(chooser), []);
    for (const { id, count } of prefectures) {
      const link = chooser.match(new RegExp(`<a href="${prefix}/mountains/${id}">[^<]+</a> (\\d+)`));
      assert.equal(Number(link?.[1]), count, id);

      // An AI client may read a single page, so nothing can be left for a second one.
      const ids = listPlaces('ja', 'mountain', id).map((place) => place.id);
      assert.equal(ids.length, count, id);
      assert.deepEqual(placeIds(await body(prefix + '/mountains/' + id)), ids, id);
      assert.deepEqual([...listRows(await body(prefix + '/mountains/' + id + '.md')).keys()], ids, id);
    }
  }
});

test('a mountain on a border appears in both prefectures with its elevation, kind of point and location', async () => {
  const { name, elevation, location } = resolvePlace('mountain-000539', 'ja');
  for (const prefecture of ['nagano', 'gifu']) {
    const cells = [name, elevation + ' m', '山頂', location];
    assert.deepEqual(row(await body('/mountains/' + prefecture), 'mountain-000539'), cells);
    assert.deepEqual(listRows(await body('/mountains/' + prefecture + '.md')).get('mountain-000539'), cells);
  }
});

test('Markdown lists give an ID on every row, and say once how to turn it into a URL', async (t) => {
  t.mock.method(SnowData.prototype, 'listStations', async () => ({ stations: [hakuba], nationwideTotal: 1 }));
  for (const [prefix, station] of [
    ['', '| 白馬 | 48141 | 長野県 | 703 m | 雪、気温 |'],
    ['/en', '| Hakuba | 48141 | Nagano | 703 m | Snow, Temp |'],
  ] as const) {
    for (const [path, id, url] of [
      ['/stations', 'station_id', '/stations/'],
      ['/ski-resorts', 'place_id', '/observations/nearby-snow?place_id='],
      ['/mountains/hokkaido', 'place_id', '/observations/nearby-snow?place_id='],
    ] as const) {
      const markdown = await body(prefix + path + '.md');
      const [beforeUrl, afterUrl, ...more] = markdown.split(': ' + origin + prefix + url + '{' + id + '}\n');
      assert.ok(afterUrl && !more.length, prefix + path);
      const isList = (block: string) => block.split('\n')[0]!.split(' | ')[1] === id;
      assert.ok(!beforeUrl!.split('\n\n').some(isList), 'the URL comes before every list');
      const lists = afterUrl.split('\n\n').filter(isList);
      assert.ok(lists.length, prefix + path);
      for (const list of lists) assert.doesNotMatch(list, /https?:/);
      assert.ok(!(await body(prefix + path)).includes('{' + id + '}'), 'HTML links every row instead');
    }
    const stations = await body(prefix + '/stations.md');
    assert.ok(stations.includes('\n' + station + '\n'));
    assert.ok(stations.includes('](' + origin + prefix + '/regions)'));
    // The title already names the prefecture, which is all the catalog gives for some mountains.
    const mountains = listRows(await body(prefix + '/mountains/hokkaido.md'));
    assert.equal(mountains.get('mountain-000035')?.at(-1), '石狩山地');
    assert.equal(mountains.get('mountain-016746')?.at(-1), '—');
  }
});

test('only prefectures have a list of mountains, and search engines may index it', async () => {
  for (const area of ['tohoku', 'koshin', 'unknown']) assert.equal((await get('/mountains/' + area)).status, 404, area);
  assert.equal((await get('/mountains/nagano')).headers.get('x-robots-tag'), null);
});

test('both lists offer the name search for their kind of place', async () => {
  for (const [path, kind] of [
    ['/ski-resorts', 'ski_resort'],
    ['/mountains', 'mountain'],
  ]) {
    const html = await body(path);
    const form = html.match(/<form\b[\s\S]*?<\/form>/)?.[0];
    assert.ok(form?.includes('action="/observations/nearby-snow"'));
    assert.ok(form.includes('<input type="hidden" name="kind" value="' + kind + '">'));
    assert.ok(html.includes('<link rel="stylesheet" href="/search.css">'));
    assert.ok((await body(path + '.md')).includes('](' + origin + '/observations/nearby-snow)'));
    assert.ok((await body('/observations/nearby-snow')).includes('<a href="' + path + '">'));
  }
});

test('elevation bands include their lower bound and keep unknown elevations separate', () => {
  assert.deepEqual([1000, 999.9, 500, 499.9, null].map(elevationBand), [
    'at-least-1000',
    '500-to-under-1000',
    '500-to-under-1000',
    'below-500',
    'unknown',
  ]);
  assert.equal(elevationBand(0), 'below-500');
});

test('each prefecture links to short, disjoint elevation lists covering the full directory', async () => {
  const { prefectures } = placeDirectory('mountain');
  assert.equal(prefectures.length, 47);
  for (const prefix of ['', '/en']) {
    for (const { id, count } of prefectures) {
      const path = prefix + '/mountains/' + id;
      const full = await body(path + '.md');
      const header = full.split('##')[0]!;
      const places = listPlaces('ja', 'mountain', id);
      const bands = [
        [
          'at-least-1000',
          prefix ? '1,000 m and above' : '1,000 m 以上',
          places.filter((p) => p.elevation !== null && p.elevation >= 1000),
        ],
        [
          '500-to-under-1000',
          prefix ? '500 m to under 1,000 m' : '500 m 以上 1,000 m 未満',
          places.filter((p) => p.elevation !== null && p.elevation >= 500 && p.elevation < 1000),
        ],
        [
          'below-500',
          prefix ? 'Below 500 m' : '500 m 未満',
          places.filter((p) => p.elevation !== null && p.elevation < 500),
        ],
        ['unknown', prefix ? 'Unknown elevation' : '標高不明', places.filter((p) => p.elevation === null)],
      ] as const;
      const combined: string[] = [];
      const rows = (md: string) => md.match(/^\| .*? \| mountain-\d+ \| .*$/gm) ?? [];
      for (const [slug, label, members] of bands) {
        const target = path + '/' + slug + '.md';
        const size = members.length + (prefix ? '' : '件');
        if (!members.length) {
          if (slug !== 'unknown') assert.ok(header.includes(label + ': ' + size), target);
          assert.ok(!header.includes(target), target);
          continue;
        }
        assert.ok(header.includes(label + ': [' + size + '](' + origin + target + ')'), target);
        const page = await body(target);
        assert.ok(page.length < 48000, target + ' ' + page.length);
        assert.ok(page.split('\n')[0]!.includes(label), target);
        const [top, bottom] = page.split('\n| ---');
        assert.match(top!, prefix ? /filtered subset/ : /一部/);
        assert.ok(top!.includes('[' + count + '](' + origin + path + '.md)'), target);
        for (const [other, , items] of bands) {
          if (other === slug || !items.length) continue;
          const url = origin + path + '/' + other + '.md';
          assert.ok(top!.includes(url) && bottom!.includes(url), url);
        }
        const entries = rows(page);
        assert.deepEqual(
          entries.map((line) => line.split(' | ')[1]),
          members.map((p) => p.id),
          target,
        );
        combined.push(...entries);
      }
      assert.deepEqual(combined, rows(full), path);
    }
  }
  assert.equal((await get('/mountains/chiba/invalid.md')).status, 404);
});

test('Markdown directories identify complete and filtered lists and end with the actual row count', async (t) => {
  t.mock.method(SnowData.prototype, 'listStations', async () => ({ stations: [hakuba], nationwideTotal: 1 }));
  for (const prefix of ['', '/en']) {
    for (const [path, count, filtered] of [
      ['/ski-resorts.md', placeDirectory('ski_resort').total, false],
      ['/mountains/hokkaido.md', listPlaces('ja', 'mountain', 'hokkaido').length, false],
      [
        '/mountains/hokkaido/below-500.md',
        listPlaces('ja', 'mountain', 'hokkaido').filter((p) => p.elevation !== null && p.elevation < 500).length,
        true,
      ],
      ['/stations.md', 1, false],
      ['/stations.md?q=Hakuba', 1, true],
      ['/stations.md?region=nagano', 1, true],
      ['/stations.md?element=temperature', 1, true],
    ] as const) {
      const md = await body(prefix + path);
      assert.ok(
        md
          .split('|')[0]!
          .includes(filtered ? (prefix ? 'filtered subset' : '一部') : prefix ? 'complete list' : '全件'),
        path,
      );
      assert.ok(
        md
          .trimEnd()
          .endsWith(
            prefix
              ? 'End of list (' + count + (count === 1 ? ' entry)' : ' entries)')
              : '一覧の終わり（' + count + '件）',
          ),
        path,
      );
    }
  }
});
