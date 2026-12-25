import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  listPlaces,
  type NearbySnowOptions,
  nearbySnowPath,
  placeDirectory,
  placePageSize,
  SnowData,
} from '@powdercrawl/snow-data/query';
import { areaByName } from '@powdercrawl/snow-data/stations/regions';
import { parse } from 'csv-parse/sync';
import { openPlaceIndex, placeAt } from '../../packages/snow-data/src/query/place-index.ts';
import { prefectures } from '../../scripts/shared/prefectures.ts';

const origin = 'https://powder.example';
const path = origin + nearbySnowPath;
// Any D1 access before the user has picked a destination fails this test.
const search = (options: NearbySnowOptions) => new SnowData({} as D1Database, origin).nearbySnow(options);

function master(name: string): Record<string, string>[] {
  return parse(readFileSync('data/' + name + '/master.csv'), { columns: true });
}

test('the generated place index keeps the coordinates and point types of both masters', () => {
  const mountains = master('mountains');
  const resorts = master('ski-resorts').filter((r) => r.status === 'verified' || r.status === 'estimated');
  const points = new Map([...mountains, ...resorts].map((r) => [r.mountain_id ?? r.resort_id, r]));
  for (const [index, id] of [...points.keys()].sort().entries()) {
    const record = points.get(id)!;
    for (const point of record.resort_id ? (['upper', 'base'] as const) : [undefined]) {
      const place = placeAt(index, 'ja', point);
      const column = point ? point + '_' : '';
      const elevation = record[column + 'elevation_m'];
      assert.equal(place.id, id);
      assert.equal(place.name, record.name_ja);
      assert.equal(place.point, point ?? record.point_type);
      assert.equal(place.latitude, Number(record[column + 'latitude']));
      assert.equal(place.longitude, Number(record[column + 'longitude']));
      assert.equal(place.elevation, elevation === '' ? null : Number(elevation));
      assert.equal(place.estimated, point ? record.status === 'estimated' : record.point_type === 'representative');
    }
  }
});

test('the index opens each column on first use and parses only selected rows', () => {
  const reads: string[] = [];
  const index = openPlaceIndex({
    get names() {
      reads.push('names');
      return '北山\n南山';
    },
    get ids() {
      reads.push('ids');
      return 'mountain-000001\nmountain-000002';
    },
    get prefectures() {
      reads.push('prefectures');
      return 'nagano\ngifu|nagano';
    },
    get details() {
      reads.push('details');
      return '["北山","","summit",[36,138,500]]\nnot parsed';
    },
  });
  assert.deepEqual(reads, []);
  assert.equal(index.lookup('東山', undefined, 0).total, 0);
  assert.equal(index.lookup('北山', undefined, 0).selected, 0);
  assert.deepEqual(reads, ['names']);
  assert.equal(index.lookup('', 'mountain-000001', 0).selected, 0);
  assert.deepEqual(reads, ['names', 'ids']);
  assert.deepEqual(
    [...index.rowsByPrefecture('mountain')],
    [
      ['nagano', [0, 1]],
      ['gifu', [1]],
    ],
  );
  assert.equal(index.rowsByPrefecture('ski_resort').size, 0);
  assert.deepEqual(reads, ['names', 'ids', 'prefectures']);
  assert.equal(index.placeAt(0, 'ja').name, '北山');
  assert.equal(index.placeAt(0, 'en').location, 'Nagano');
  assert.deepEqual(reads, ['names', 'ids', 'prefectures', 'details']);
});

test('every mountain and ski resort of the masters is listed in each prefecture it belongs to', () => {
  const prefectureIds = prefectures.map((name) => areaByName(name)!.id);
  const members = {
    mountain: master('mountains').map((row) => ({ id: row.mountain_id, in: row.prefecture_ids.split('|') })),
    ski_resort: master('ski-resorts').map((row) => ({
      id: row.resort_id,
      in: [prefectureIds[Number(row.prefecture_code) - 1]],
    })),
  };
  for (const kind of ['mountain', 'ski_resort'] as const) {
    const directory = placeDirectory(kind);
    assert.equal(directory.total, members[kind].length);
    // North to south, leaving out prefectures without a place of this kind.
    assert.deepEqual(
      directory.prefectures.map(({ id }) => id),
      prefectureIds.filter((id) => members[kind].some((place) => place.in.includes(id))),
    );
    for (const { id, count } of directory.prefectures) {
      const listed = listPlaces('ja', kind, id).map((place) => place.id);
      const expected = members[kind].filter((place) => place.in.includes(id)).map((place) => place.id);
      assert.equal(count, expected.length, id);
      assert.deepEqual(listed.sort(), expected.sort(), id);
    }
    assert.deepEqual(listPlaces('ja', kind, 'tohoku'), []);
  }
});

test('mountains are listed from the highest, and the ski resorts of a municipality stay together', () => {
  for (const { id } of placeDirectory('mountain').prefectures) {
    const elevations = listPlaces('ja', 'mountain', id).map((place) => place.elevation ?? -Infinity);
    assert.deepEqual(
      elevations,
      elevations.toSorted((a, b) => b - a),
      id,
    );
  }
  for (const { id } of placeDirectory('ski_resort').prefectures) {
    const resorts = listPlaces('ja', 'ski_resort', id);
    const runs = resorts.map((place) => place.location).filter((location, i, all) => location !== all[i - 1]);
    assert.equal(runs.length, new Set(runs).size, id);
    // Both ends of the lifts come in the same order, so a table can show them side by side.
    const bases = listPlaces('ja', 'ski_resort', id, 'base');
    assert.deepEqual(
      bases.map((place) => [place.id, place.point]),
      resorts.map((place) => [place.id, 'base']),
    );
  }
});

test('a listed place names the prefecture of its list only when it spans others as well', () => {
  const mountains = new Map(master('mountains').map((row) => [row.mountain_id, row]));
  for (const lang of ['ja', 'en'] as const) {
    for (const prefecture of placeDirectory('mountain').prefectures) {
      for (const { id, location, locality } of listPlaces(lang, 'mountain', prefecture.id)) {
        const { areas, prefecture_ids } = mountains.get(id)!;
        const expected = prefecture_ids.includes('|') ? location : areas.split('|').join(lang === 'ja' ? '・' : ', ');
        assert.equal(locality, expected, id);
      }
    }
    const resort = listPlaces(lang, 'ski_resort', 'nagano').find(({ id }) => id === 'ski-000360');
    assert.equal(resort?.locality, '白馬村');
  }
});

test('one reading, alias, romanized name or substring still requires a choice', async () => {
  for (const query of ['ヨウテイザン', 'ようていざん', '蝦夷富士', 'yoteizan', ' ＹＯＴＥＩＺＡＮ ']) {
    const result = await search({ query });
    assert.equal(result.status, 'candidates');
    assert.equal(result.place, null);
    assert.equal(result.candidateTotal, 1);
    assert.deepEqual(
      result.candidates.map((c) => c.name),
      ['羊蹄山'],
    );
    assert.equal(result.candidates[0].url, path + '?place_id=mountain-000105');
  }
  const alias = await search({ query: '白馬乗鞍岳' });
  assert.deepEqual(
    alias.candidates.map((c) => c.id),
    ['mountain-000463'],
  );
  assert.match(alias.candidates[0].location, /新潟県・長野県.*北アルプス/);
  const partial = await search({ query: '八方尾根' });
  assert.deepEqual(
    partial.candidates.map((c) => c.name),
    ['白馬八方尾根スキー場'],
  );
  assert.equal(partial.candidates[0].point, 'upper');
  assert.equal(partial.candidates[0].estimated, true);
});

test('a mountain name shared with an alias requires a choice before reading stations', async () => {
  const result = await search({ query: '乳頭山', kind: 'mountain', hours: 6, radiusKm: 25, limit: 1 });
  assert.equal(result.status, 'candidates');
  assert.equal(result.place, null);
  assert.deepEqual(
    result.candidates.map((p) => [p.id, p.name, p.elevation]),
    [
      ['mountain-016389', '乳頭山', 234],
      ['mountain-000172', '烏帽子岳', 1478],
    ],
  );
  assert.equal(result.candidates[1].url, path + '?place_id=mountain-000172&period_hours=6&radius_km=25&limit=1');
});

test('an explicit ski point finds resort matches even when a mountain has the exact name', async () => {
  for (const point of ['upper', 'base'] as const) {
    for (const [query, id] of [
      ['ニセコアンヌプリ', 'ski-000004'],
      ['霧ヶ峰', 'ski-000326'],
      ['立山', 'ski-000303'],
    ]) {
      const result = await search({ query, point });
      assert.equal(result.status, 'candidates');
      assert.deepEqual(
        result.candidates.map((p) => [p.id, p.point]),
        [[id, point]],
      );
      assert.equal(new URL(result.url).searchParams.get('point'), point);
    }
  }
  const second = await search({ query: '氷ノ山', point: 'base', offset: 1 });
  assert.equal(second.candidateTotal, 2);
  assert.deepEqual(
    second.candidates.map((p) => p.id),
    ['ski-000438'],
  );
  const mountain = { query: 'ニセコアンヌプリ', kind: 'mountain', point: 'base' } as const;
  await assert.rejects(search(mountain), /Omit point for a mountain/);
});

test('ambiguous official names preserve settings on each candidate URL', async () => {
  const query = '赤倉温泉スキー場';
  const result = await search({ query, point: 'base', hours: 6, radiusKm: 25, limit: 1 });
  assert.equal(result.status, 'candidates');
  assert.equal(result.candidateTotal, 2);
  assert.deepEqual(
    result.candidates.map((c) => [c.id, c.location, c.point]),
    [
      ['ski-000199', '山形県最上町', 'base'],
      ['ski-000269', '新潟県妙高市', 'base'],
    ],
  );
  const settings = '&point=base&period_hours=6&radius_km=25&limit=1';
  assert.equal(result.url, path + '?q=' + encodeURIComponent(query) + settings);
  assert.equal(result.candidates[1].url, path + '?place_id=ski-000269' + settings);
  const mixed = await search({ query: '白馬', point: 'base' });
  assert.ok(mixed.candidates.some((p) => p.kind === 'mountain' && !new URL(p.url).searchParams.has('point')));
  assert.ok(
    mixed.candidates.some((p) => p.kind === 'ski_resort' && new URL(p.url).searchParams.get('point') === 'base'),
  );
});

test('a kind limits a name search to mountains or ski resorts', async () => {
  const query = '白馬';
  const all = await search({ query });
  const mountains = await search({ query, kind: 'mountain' });
  const resorts = await search({ query, kind: 'ski_resort' });
  assert.ok(mountains.candidates.length && mountains.candidates.every((p) => p.kind === 'mountain'));
  assert.ok(resorts.candidates.length && resorts.candidates.every((p) => p.kind === 'ski_resort'));
  assert.equal(mountains.candidateTotal + resorts.candidateTotal, all.candidateTotal);
  assert.equal(new URL(resorts.url).searchParams.get('kind'), 'ski_resort');
  assert.equal((await search({ query: '羊蹄山', kind: 'ski_resort' })).status, 'not_found');
});

test('candidate pages stay distinct from the station limit and from no matches', async () => {
  const query = '城山';
  const first = await search({ query, limit: 1 });
  assert.equal(first.candidates.length, placePageSize);
  assert.ok(first.candidates.every((p) => p.name === query));
  const ids = [];
  for (let offset = 0; offset < first.candidateTotal; offset += placePageSize) {
    const page = await search({ query, offset, limit: 1 });
    assert.equal(page.status, 'candidates');
    assert.equal(page.candidateTotal, first.candidateTotal);
    assert.equal(page.offset, offset);
    assert.equal(Number(new URL(page.url).searchParams.get('offset')), offset);
    ids.push(...page.candidates.map((p) => p.id));
  }
  assert.equal(ids.length, first.candidateTotal);
  assert.equal(new Set(ids).size, ids.length);
  const unknown = await search({ query: 'no such place' });
  assert.equal(unknown.status, 'not_found');
  assert.equal(unknown.candidateTotal, 0);
  assert.deepEqual(unknown.candidates, []);
});

test('invalid names, IDs, conditions and mountain point overrides fail before station lookup', async () => {
  const query = '白馬岳';
  const placeId = 'mountain-000465';
  for (const input of [
    {},
    { query: '　' },
    { query: 'a'.repeat(101) },
    { query, placeId },
    { placeId: 'ski-999999' },
    { placeId: '' },
    { placeId, point: 'base' },
    { query, point: 'upper' },
    { query, point: 'side' },
    { query, hours: 1 },
    { query, radiusKm: 0 },
    { query, radiusKm: 201 },
    { query, radiusKm: Infinity },
    { query, limit: 0 },
    { query, limit: 1.5 },
    { query, limit: 101 },
    { query, offset: -1 },
    { placeId, offset: 1 },
    { placeId, kind: 'mountain' },
    { query, kind: 'resort' },
  ])
    await assert.rejects(search(input as NearbySnowOptions), RangeError);
});
