import assert from 'node:assert/strict';
import test from 'node:test';
import { areaByName, regionIds } from '@powdercrawl/snow-data/stations/regions';
import { createWebApp } from '../../apps/worker/src/web';
import { database } from '../support/database';

const origin = 'https://powder.example';
const app = createWebApp();

function stationRows(markdown: string) {
  return markdown.match(/^\| .+? \| \d{5} \| .+ \|$/gm) ?? [];
}

test('the station search example in llms.txt returns Hakuba on the request origin', async (t) => {
  const DB = await database(t);
  const llms = await (await app.request(origin + '/llms.txt', {}, { DB })).text();
  const stations = llms.split('\n').find((line) => line.startsWith('- [Stations](' + origin + '/en/stations.md)'));
  assert.ok(stations);
  const example = stations.match(/\]\(([^)]+\?q=Hakuba)\)/)?.[1];
  assert.equal(example, origin + '/en/stations.md?q=Hakuba');

  const response = await app.request(example, {}, { DB });
  assert.equal(response.status, 200);
  const rows = stationRows(await response.text());
  assert.equal(rows.length, 1);
  assert.match(rows[0]!, /^\| Hakuba \| 48141 \|/);
});

test('regional Markdown directories cover the active stations once and distinguish table and national counts', async (t) => {
  const DB = await database(t);
  const { results: active } = await DB.prepare('SELECT id, region_id FROM stations WHERE is_active=1 ORDER BY id').all<{
    id: string;
    region_id: string;
  }>();
  assert.equal(regionIds.length, 8);
  for (const [prefix, lang] of [
    ['', 'ja'],
    ['/en', 'en'],
  ] as const) {
    const path = origin + prefix + '/stations.md';
    const get = async (query = '') => {
      const response = await app.request(path + query, {}, { DB });
      assert.equal(response.status, 200, path + query);
      return response.text();
    };
    const full = await get();
    const header = full.split('##')[0]!;
    const counts = (listed: number) =>
      prefix
        ? `Stations in this table: ${listed}\n- Nationwide total: ${active.length}\n`
        : `この表の観測所数: ${listed}\n- 全国の観測所数: ${active.length}\n`;
    assert.ok(header.includes(counts(active.length)));
    assert.equal(header.match(/\.md\?region=/g)?.length, 8);
    assert.deepEqual(
      stationRows(full).map((row) => row.split(' | ')[1]),
      active.map((s) => s.id),
    );
    const legend = prefix
      ? 'Snow = Snow depth and snowfall, Precip = Precipitation, Temp = Temperature'
      : '雪 = 積雪深・降雪量、降水 = 降水量';
    assert.ok(full.includes(legend + '\n\n| '));
    assert.ok(full.includes(prefix ? ' | Snow, Precip, Temp, Wind |' : ' | 雪、降水、気温、風 |'));
    const filteredRows = async (query: string, scope: string) => {
      const md = await get(query);
      const rows = stationRows(md);
      const top = md.split('##')[0]!;
      assert.ok(md.startsWith((prefix ? '# Station directory · ' : '# 観測所一覧 · ') + scope + '\n'), query);
      assert.match(top, prefix ? /filtered subset/ : /一部/);
      assert.ok(top.includes(counts(rows.length)), query);
      assert.ok(md.includes(legend + '\n\n| '));
      return { md, rows };
    };
    const combined: string[] = [];
    for (const id of regionIds) {
      const name = areaByName(id)![lang];
      const query = '?region=' + id;
      const { md, rows } = await filteredRows(query, name);
      assert.ok(md.length < 48_000, path + query + ' ' + md.length);
      const label = name + (prefix ? ' (' + rows.length + ')' : ' ' + rows.length + '件');
      assert.ok(header.includes('[' + label + '](' + path + query + ')'), label);
      assert.deepEqual(
        rows.map((row) => row.split(' | ')[1]),
        active.filter((s) => s.region_id === id).map((s) => s.id),
      );
      combined.push(...rows);
    }
    assert.deepEqual(combined.sort(), stationRows(full).sort());
    await filteredRows('?region=nagano', prefix ? 'Nagano' : '長野県');
    await filteredRows('?element=temperature', prefix ? 'Temperature' : '気温');
    const empty = await filteredRows('?q=NoMatch', prefix ? 'Results for “NoMatch”' : '「NoMatch」の検索結果');
    assert.equal(empty.rows.length, 0);
    const mixed = await filteredRows(
      '?q=Hakuba&region=koshin&element=snow_depth',
      prefix
        ? 'Koshin · Snow depth and snowfall · Results for “Hakuba”'
        : '甲信 · 積雪深・降雪量 · 「Hakuba」の検索結果',
    );
    assert.ok(mixed.rows.some((row) => row.includes(' | 48141 | ')));
    assert.match(await get('?region=all'), prefix ? /complete list/ : /全件を掲載/);
  }
});
