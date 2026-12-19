import assert from 'node:assert/strict';
import test from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';
import { resolveRegionFilter, unknownRegionMessage } from '@powdercrawl/snow-data/query/filters';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import {
  areaByInput,
  areaByName,
  areaDirectory,
  areaSearchNames,
  areaSuggestions,
  regionIds,
} from '@powdercrawl/snow-data/stations/regions';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';
import { createWebApp } from '../apps/worker/src/web';
import { database } from './support/database';

const origin = 'https://powder.example';

test('a region argument accepts slugs, Japanese and English names and readings in any case or width', () => {
  const expected: Record<string, string[]> = {
    niigata: [
      'niigata',
      'NIIGATA',
      'ＮＩＩＧＡＴＡ',
      ' 新潟 ',
      '新潟県',
      'にいがた',
      'ニイガタ',
      'ﾆｲｶﾞﾀ',
      'にいがたけん',
      'Niigata Prefecture',
      'niigata-ken',
    ],
    chubu: ['chubu', '中部', '中部地方', 'ちゅうぶ', 'チュウブチホウ', 'Chubu region'],
    tohoku: ['Tōhoku', 'TOHOKU', '東北'],
    tokyo: ['東京', '東京都', 'とうきょうと', 'tokyo-to'],
    kyoto: ['京都府', 'きょうとふ', 'Kyoto fu'],
    kinki: ['近畿', 'kansai', '関西', 'かんさい', 'Kansai region', 'Kinki region'],
    kyushu: [
      'kyushu',
      '九州',
      '九州・沖縄地方',
      '九州沖縄',
      'きゅうしゅうおきなわ',
      'Kyushu and Okinawa',
      'Kyushu and Okinawa region',
      'Kyushu-Okinawa',
      'きゅうしゅう',
    ],
    hokuriku: ['北陸', '北陸地方', '北陸４県', 'ホクリク', 'Hokuriku'],
    'hokuriku-3': ['北陸3県', '北陸３県', '北陸三県', 'ほくりくさんけん', 'hokuriku-3'],
    'kanto-koshin': ['関東甲信', '関東甲信地方', 'Kantō Kōshin'],
    koshin: ['甲信', 'コウシン'],
    koshinetsu: ['甲信越', 'Kōshinetsu'],
    shinetsu: ['信越', 'シンエツ'],
    tokai: ['東海', 'Tōkai'],
    hokkaido: ['hokkaido', '北海道', 'ほっかいどう', 'Hokkaido Prefecture'],
  };
  for (const [id, inputs] of Object.entries(expected)) {
    for (const input of inputs) assert.equal(resolveRegionFilter(input)?.id, id, input);
  }
  for (const input of ['全国', '日本', 'Japan', 'ALL', undefined]) {
    assert.deepEqual(resolveRegionFilter(input), { id: undefined, ja: '全国', en: 'Japan' });
  }
  for (const input of ['関東甲信越', 'nigata', 'x'.repeat(101)]) {
    assert.equal(resolveRegionFilter(input), undefined, input);
  }
});

test('names indexed for station search are unchanged and resolve as before', () => {
  assert.deepEqual(areaSearchNames('niigata'), ['niigata', '新潟', '新潟県']);
  assert.deepEqual(areaSearchNames('kinki'), ['kinki', '近畿地方', '近畿', '関西', '関西地方', 'kansai']);
  assert.equal(areaByName('にいがた'), undefined);
  for (const { id } of areaDirectory()) {
    for (const name of areaSearchNames(id)) assert.equal(areaByInput(name), areaByName(name), name);
  }
});

test('the area directory lists every region and prefecture with consistent membership', () => {
  const areas = areaDirectory();
  const regions = areas.filter((area) => area.type === 'region');
  const prefectures = areas.filter((area) => area.type === 'prefecture');
  assert.deepEqual(
    regions.map(({ id }) => id),
    regionIds,
  );
  assert.equal(regions.length, 8);
  assert.equal(prefectures.length, 47);
  const groups = areas.filter((area) => area.type === 'multi_prefecture');
  assert.equal(groups.length, 7);
  assert.deepEqual(Object.fromEntries(groups.map((group) => [group.id, [...group.prefectureIds!].sort()])), {
    hokuriku: ['fukui', 'ishikawa', 'niigata', 'toyama'],
    'hokuriku-3': ['fukui', 'ishikawa', 'toyama'],
    koshin: ['nagano', 'yamanashi'],
    shinetsu: ['nagano', 'niigata'],
    koshinetsu: ['nagano', 'niigata', 'yamanashi'],
    'kanto-koshin': ['chiba', 'gunma', 'ibaraki', 'kanagawa', 'nagano', 'saitama', 'tochigi', 'tokyo', 'yamanashi'],
    tokai: ['aichi', 'gifu', 'mie', 'shizuoka'],
  });
  assert.deepEqual(
    areas.find(({ id, type }) => id === 'niigata' && type === 'prefecture'),
    {
      id: 'niigata',
      type: 'prefecture',
      name: '新潟県',
      nameEn: 'Niigata',
      kana: 'ニイガタケン',
      regionId: 'chubu',
    },
  );
  assert.equal(regions.find(({ id }) => id === 'kyushu')?.kana, 'キュウシュウ・オキナワチホウ');
  for (const region of regions) {
    assert.deepEqual(
      region.prefectureIds,
      prefectures.filter(({ regionId }) => regionId === region.id).map(({ id }) => id),
    );
  }
  for (const area of areas) {
    assert.equal(areaByInput(area.id)?.id, area.id);
    assert.equal(areaByInput(area.name)?.id, area.id);
    assert.equal(areaByInput(area.kana)?.id, area.id);
    assert.equal(areaByInput(area.nameEn)?.id, area.id);
    assert.match(area.kana, /^[ァ-ヶー・]+$/);
  }
  // list_regions returns the same objects on every call.
  assert.ok(
    areas.every((area) => Object.isFrozen(area) && (!area.prefectureIds || Object.isFrozen(area.prefectureIds))),
  );
  assert.ok(Object.isFrozen(regionIds));
});

test('an unknown region suggests close areas without expanding a partial match', () => {
  const ids = (input: string) => areaSuggestions(input).map(({ id }) => id);
  assert.ok(ids('関東甲信越').includes('kanto-koshin'));
  assert.ok(ids('関東甲信越').includes('koshinetsu'));
  assert.deepEqual(ids('nigata'), ['niigata']);
  assert.deepEqual(ids('hokaido'), ['hokkaido']);
  assert.deepEqual(ids('長'), ['nagano', 'nagasaki']);
  assert.deepEqual(ids('新潟市'), ['niigata']);
  assert.deepEqual(ids('ZZREGION'), []);

  const message = unknownRegionMessage('関東甲信越');
  assert.match(message, /^Unknown region "関東甲信越"/);
  assert.match(message, /Did you mean/);
  assert.match(message, /Call list_regions for every value/);
  assert.doesNotMatch(unknownRegionMessage('ZZREGION'), /Did you mean/);
  assert.ok(unknownRegionMessage('x'.repeat(500)).includes(JSON.stringify('x'.repeat(100)) + '.'));
});

test('queries reject an unknown region with the explanation', async () => {
  const data = new SnowData({} as D1Database, origin);
  for (const read of [
    () => data.rankings({ region: '関東甲信越' }),
    () => data.search({ region: '関東甲信越' }),
    () => data.searchObservations({ region: '関東甲信越' }),
  ]) {
    await assert.rejects(
      read,
      (error) => error instanceof RangeError && error.message === unknownRegionMessage('関東甲信越'),
    );
  }
});

test('every spelling of a prefecture returns the same rankings and stations as its slug', async (t) => {
  const db = await database(t);
  const now = Date.parse('2026-11-30T00:00:00+09:00');
  const data = new SnowData(db, origin, 'ja', now);
  const rankings = await data.rankings({ region: 'niigata' });
  const stations = await data.search({ region: 'niigata', limit: 100 });
  assert.ok(stations.total > 0);
  for (const region of ['新潟県', '新潟', 'にいがた', 'Niigata Prefecture']) {
    assert.deepEqual(await data.rankings({ region }), rankings, region);
    assert.deepEqual(await data.search({ region, limit: 100 }), stations, region);
  }
});

test('rankings and searches use the combined prefectures at one reference hour', async (t) => {
  const db = await database(t);
  const now = Date.UTC(2026, 11, 10);
  const data = new SnowData(db, origin, 'en', now);
  // One reading per prefecture. Niigata leads in four-prefecture Hokuriku,
  // while Toyama and Ishikawa share first place in the three-prefecture area.
  const insert = db.prepare(`INSERT INTO observations
    SELECT id,?1,0,8,?2,8,'observed','observed','{}',?1,?1 FROM stations
    WHERE prefecture_id=?3 AND is_active=1 AND snow_id IS NOT NULL ORDER BY id LIMIT 1`);
  const amounts = { niigata: 35, toyama: 20, ishikawa: 20, fukui: 12, gunma: 24, nagano: 14, yamanashi: 8 };
  await db.batch(Object.entries(amounts).map(([prefecture, amount]) => insert.bind(now, amount, prefecture)));

  const four = await data.rankings({ region: '北陸４県' });
  const three = await data.rankings({ region: '北陸三県' });
  assert.equal(four.url, origin + '/en/regions/hokuriku/rankings/snowfall/24h');
  assert.equal(three.url, origin + '/en/regions/hokuriku-3/rankings/snowfall/24h');
  assert.equal(four.observedAt, jstTimestamp(now));
  assert.deepEqual(
    four.rows.map(({ rank }) => rank),
    [1, 2, 2, 4],
  );
  assert.deepEqual(
    three.rows.map(({ rank }) => rank),
    [1, 1, 3],
  );
  assert.equal(four.rows[0].station.prefectureId, 'niigata');
  assert.deepEqual(
    new Set(three.rows.slice(0, 2).map(({ station }) => station.prefectureId)),
    new Set(['toyama', 'ishikawa']),
  );
  for (const result of [three, four]) {
    assert.equal(result.eligible, result.rows.length);
    assert.equal(result.excluded, result.total - result.eligible);
  }
  const niigata = await data.search({ region: 'niigata', element: 'snow_depth' });
  assert.equal(four.total - three.total, niigata.total);
  const detail = await data.region('hokuriku-3');
  assert.equal(detail?.url, origin + '/en/regions/hokuriku-3');
  assert.deepEqual(
    new Set(detail.stations.map(({ station }) => station.prefectureId)),
    new Set(['toyama', 'ishikawa', 'fukui']),
  );

  const filtered = await data.searchObservations({ region: '関東甲信' });
  assert.equal(filtered.url, origin + '/en/observations/search?region=kanto-koshin');
  assert.deepEqual(
    filtered.rows.map(({ station }) => [station.prefectureId, station.regionId]),
    [
      ['gunma', 'kanto'],
      ['nagano', 'chubu'],
      ['yamanashi', 'chubu'],
    ],
  );

  const tokai = await data.listStations({ region: '東海' });
  assert.deepEqual(
    new Set(tokai.map((station) => station.prefectureId)),
    new Set(['gifu', 'shizuoka', 'aichi', 'mie']),
  );
  assert.ok(tokai.some((station) => station.prefectureId === 'mie' && station.regionId === 'kinki'));
  const page = await data.search({ region: '東海', limit: 3, offset: 2 });
  assert.equal(page.url, origin + '/en/stations?region=tokai');
  assert.equal(page.total, tokai.length);
  assert.deepEqual(page.stations, tokai.slice(2, 5));
  const match = await data.search({ query: '白馬', region: '関東甲信' });
  assert.deepEqual(
    match.stations.map(({ id }) => id),
    ['48141'],
  );
});

test('Web pages redirect any accepted spelling to the region slug', async () => {
  const app = createWebApp();
  for (const [region, slug] of [
    ['にいがた', 'niigata'],
    ['Niigata Prefecture', 'niigata'],
    ['北陸三県', 'hokuriku-3'],
  ]) {
    const query = new URLSearchParams({ region, limit: '100' });
    const response = await app.request(origin + '/en/rankings/snowfall/24h.md?' + query, {}, { DB: {} });
    assert.equal(response.status, 308, region);
    assert.equal(
      response.headers.get('location'),
      origin + '/en/regions/' + slug + '/rankings/snowfall/24h.md?limit=100',
    );
  }
});

test('ranking paths accept canonical slugs and established aliases', async (t) => {
  t.mock.method(SnowData.prototype, 'rankings', async ({ region }: { region?: string }) => ({
    rows: [],
    observedAt: null,
    hours: 24,
    total: 0,
    excluded: 0,
    eligible: 0,
    source: 'https://www.data.jma.go.jp/stats/data/mdrr/',
    url: origin + '/regions/' + region + '/rankings/snowfall/24h',
  }));
  const app = createWebApp();
  const status = async (area: string) =>
    (await app.request(origin + '/regions/' + area + '/rankings/snowfall/24h', {}, { DB: {} })).status;
  for (const area of ['niigata', 'chubu', 'hokkaido', 'kansai', 'hokuriku-3', 'kanto-koshin']) {
    assert.equal(await status(area), 200, area);
  }
  for (const area of ['niigata-ken', 'niigata-', 'niigata---', 'niigata-prefecture', 'chubu-region', 'all', 'japan']) {
    assert.equal(await status(area), 404, area);
  }
});

test('MCP lists the regions and explains an unknown region', async () => {
  const env = {
    DB: {},
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint() {} },
  } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await worker.fetch(
      new Request(origin + '/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env,
      ctx,
    );
    return (
      (await response.json()) as {
        result: { isError?: boolean; structuredContent?: unknown; content: Array<{ text: string }> };
      }
    ).result;
  };

  const listed = await call('list_regions', { lang: 'en' });
  assert.equal(listed.isError, undefined);
  assert.deepEqual(listed.structuredContent, { areas: areaDirectory(), url: origin + '/en/regions' });
  assert.equal((await call('list_regions', {})).structuredContent?.url, origin + '/regions');

  const unknown = await call('get_rankings', { region: '関東甲信越' });
  assert.equal(unknown.isError, true);
  assert.equal(unknown.structuredContent, undefined);
  assert.equal(unknown.content[0].text, unknownRegionMessage('関東甲信越'));
});
