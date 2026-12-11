import assert from 'node:assert/strict';
import test from 'node:test';
import { SnowData } from '@powdercrawl/snow-data/query';
import { resolveRegionFilter, unknownRegionMessage } from '@powdercrawl/snow-data/query/filters';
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
    hokkaido: ['hokkaido', '北海道', 'ほっかいどう', 'Hokkaido Prefecture'],
  };
  for (const [id, inputs] of Object.entries(expected)) {
    for (const input of inputs) assert.equal(resolveRegionFilter(input)?.id, id, input);
  }
  for (const input of ['全国', '日本', 'Japan', 'ALL', undefined]) {
    assert.deepEqual(resolveRegionFilter(input), { id: undefined, ja: '全国', en: 'Japan' });
  }
  for (const input of ['北陸', '甲信', 'hokuriku', 'nigata', 'x'.repeat(101)]) {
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
    assert.match(area.kana, /^[ァ-ヶー・]+$/);
  }
  // list_regions returns the same objects on every call.
  assert.ok(
    areas.every((area) => Object.isFrozen(area) && (!area.prefectureIds || Object.isFrozen(area.prefectureIds))),
  );
  assert.ok(Object.isFrozen(regionIds));
});

test('an unknown region explains multi-prefecture names and suggests close areas', () => {
  const ids = (input: string) => areaSuggestions(input).map(({ id }) => id);
  assert.deepEqual(ids('北陸'), ['niigata', 'toyama', 'ishikawa', 'fukui', 'chubu']);
  assert.deepEqual(ids('hokuriku'), ids('北陸'));
  assert.deepEqual(ids('ホクリク'), ids('北陸'));
  assert.deepEqual(ids('甲信'), ['yamanashi', 'nagano', 'chubu']);
  assert.deepEqual(ids('甲信越'), ['yamanashi', 'nagano', 'niigata', 'chubu']);
  assert.deepEqual(ids('信越'), ['nagano', 'niigata', 'chubu']);
  assert.deepEqual(ids('東海'), ['gifu', 'shizuoka', 'aichi', 'mie', 'chubu', 'kinki']);
  assert.deepEqual(ids('nigata'), ['niigata']);
  assert.deepEqual(ids('hokaido'), ['hokkaido']);
  assert.deepEqual(ids('長'), ['nagano', 'nagasaki']);
  assert.deepEqual(ids('新潟市'), ['niigata']);
  assert.deepEqual(ids('ZZREGION'), []);

  const message = unknownRegionMessage('北陸');
  assert.match(message, /^Unknown region "北陸"\. Hokuriku \(北陸\) is not an area\./);
  assert.match(
    message,
    /Pass one of its prefectures \(niigata, toyama, ishikawa, fukui\) or a region that contains them \(chubu\)\./,
  );
  // The areas of a multi-prefecture name are listed once.
  assert.doesNotMatch(message, /Did you mean/);
  assert.match(
    unknownRegionMessage('関東甲信'),
    /Koshin \(甲信\) is not an area\. .* Did you mean kanto \(関東地方\)\?/,
  );
  assert.match(message, /Regions and their prefectures: hokkaido; tohoku: aomori, .*; kyushu: .*okinawa\./);
  assert.match(message, /Call list_regions for every value/);
  assert.match(unknownRegionMessage('甲信'), /\(yamanashi, nagano\)/);
  assert.doesNotMatch(unknownRegionMessage('ZZREGION'), /Did you mean/);
  assert.ok(unknownRegionMessage('x'.repeat(500)).includes(JSON.stringify('x'.repeat(100)) + '.'));
});

test('queries reject an unknown region with the explanation', async () => {
  const data = new SnowData({} as D1Database, origin);
  for (const read of [
    () => data.rankings({ region: '北陸' }),
    () => data.search({ region: '北陸' }),
    () => data.searchObservations({ region: '北陸' }),
  ]) {
    await assert.rejects(
      read,
      (error) => error instanceof RangeError && error.message === unknownRegionMessage('北陸'),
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

test('Web pages redirect any accepted spelling to the region slug', async () => {
  const app = createWebApp();
  for (const region of ['にいがた', 'Niigata Prefecture']) {
    const query = new URLSearchParams({ region, limit: '100' });
    const response = await app.request(origin + '/en/rankings/snowfall/24h.md?' + query, {}, { DB: {} });
    assert.equal(response.status, 308, region);
    assert.equal(response.headers.get('location'), origin + '/en/regions/niigata/rankings/snowfall/24h.md?limit=100');
  }
});

test('a ranking path accepts only the area names it accepted before', async (t) => {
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
  for (const area of ['niigata', 'chubu', 'hokkaido', 'kansai']) assert.equal(await status(area), 200, area);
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

  const unknown = await call('get_rankings', { region: '北陸' });
  assert.equal(unknown.isError, true);
  assert.equal(unknown.structuredContent, undefined);
  assert.equal(unknown.content[0].text, unknownRegionMessage('北陸'));
});
