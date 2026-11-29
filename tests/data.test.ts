import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unzipSync, zipSync } from 'fflate';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';
import { SnowData } from '../src/data/query';
import { refreshStations, joinStationMasters } from '../src/data/master';
import { HOUR } from '../src/ingest/csv';

test('official master joins and atomic weekly refresh', async t => {
  const archives = await Promise.all(['ame','snow'].map(kind => readFile(`tests/fixtures/master/${kind}_master.zip`)));
  const joined = joinStationMasters(...archives);
  assert.deepEqual(joined.stations.map(site => [site.id, site.snow_id, site.name_en]), [
    ['48141','48920','Hakuba'], ['74182','74900','Kochi'],
  ]);
  assert.ok(JSON.parse(joined.stations[1].elements).includes('wind'));

  const db = await database(t);
  // Databases seeded before the archives had separate versions record one shared date.
  await db.prepare("UPDATE station_master SET version='20260324'").run();
  const served = [...archives];
  const redated = (index: number, date: string) => {
    const [[name, csv]] = Object.entries(unzipSync(archives[index]));
    return zipSync({ [name.replace('20260324', date)]: csv });
  };
  const original = fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname !== 'www.jma.go.jp') return original(input, init);
    return new Response(served[url.pathname.endsWith('/ame_master.zip') ? 0 : 1]);
  });
  const data = new SnowData(db, 'https://powder.example');
  assert.equal((await data.stationIds()).length, 336);
  const changed = await refreshStations(db);
  assert.equal(changed.changed, true);
  assert.deepEqual(await data.stationIds(), ['48141', '74182']);
  assert.equal((await refreshStations(db)).changed, false);
  assert.equal(await db.prepare('SELECT count(*) n FROM stations').first('n'), 336);
  served[1] = redated(1, '20260325');
  assert.equal((await refreshStations(db)).changed, true);
  const version = () => db.prepare('SELECT version FROM station_master WHERE id=1').first('version');
  assert.equal(await version(), '20260324/20260325');
  served[0] = redated(0, '20260326');
  served[1] = archives[1];
  assert.equal((await refreshStations(db)).changed, false);
  assert.equal(await version(), '20260324/20260325');
  served[1] = redated(1, '20260325');
  assert.equal((await refreshStations(db)).changed, true);
  assert.equal(await version(), '20260326/20260325');
  served[0] = archives[0];
  served[1] = redated(1, '20260327');
  assert.equal((await refreshStations(db)).changed, false);
  assert.equal(await version(), '20260326/20260325');
});

async function database(t: test.TestContext) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  for (const name of (await readdir('migrations')).filter(name => name.endsWith('.sql')).sort()) {
    const sql = await readFile('migrations/' + name, 'utf8');
    await db.batch(splitSql(sql).map(statement => db.prepare(statement)));
  }
  return db;
}

test('shared station search, freshness boundaries, gaps, quality, ties and retention', async t => {
  const db = await database(t);
  const at = Date.parse('2026-11-30T00:00:00+09:00');
  const data = (now = at) => new SnowData(db, 'https://powder.example', 'ja', now);
  for (const name of ['48141', 'Hakuba', '白馬', 'はくば']) {
    assert.equal((await data().search({ query: name })).stations[0].id, '48141');
  }
  const nagano = (await data().search({ region: '長野県', limit: 100 })).stations;
  const naganoIds = nagano.map(station => station.id);
  assert.ok(nagano.length > 5 && nagano.every(station => station.regionId === 'chubu'));
  assert.equal((await data().search({ query: '長野県' })).total, nagano.length);
  assert.equal((await data().search({ region: 'nagano', offset: 200 })).total, nagano.length);
  const page = await data().search({ region: '長野県', offset: 2, limit: 3 });
  assert.deepEqual(page.stations, nagano.slice(2, 5));
  assert.equal(page.url, 'https://powder.example/stations?region=nagano&limit=3&offset=2');
  assert.equal((await data().rankings({ region:'長野県' })).observedAt, null);
  assert.equal((await data().latest('48141')).observation.snowDepth.value, null);
  assert.equal(await data().latest('00000'), null);
  const insert = db.prepare(`INSERT INTO observations VALUES (?,?,0,8,?,?,'observed',?,'{}',?,?)`);
  const observation = (id, time, snowfall, quality, status = 'observed') =>
    insert.bind(id, time, snowfall, quality, status, time+55*60_000, time+56*60_000);
  await db.batch([
    observation(naganoIds[0], at, 7, 5), observation(naganoIds[1], at, 7, 8),
    observation(naganoIds[2], at, 0, 8), observation(naganoIds[3], at, 42, 4),
    observation(naganoIds[4], at, null, 1, 'missing'),
    observation(naganoIds[5], at, null, null, 'out_of_season'),
    observation(naganoIds[6], at-HOUR, 90, 8), observation(naganoIds[0], at-2*HOUR, 3, 8),
    observation(naganoIds[0], at-336*HOUR, 999, 8),
  ]);
  await db.prepare("UPDATE observations SET snow_depth=NULL,snow_depth_status='no_phenomenon' WHERE station_id=? AND observed_at=?")
    .bind(naganoIds[1], at).run();
  for (const [age, freshness] of [[90*60_000, 'fresh'], [90*60_000+1, 'delayed'], [120*60_000, 'delayed'], [120*60_000+1, 'stale']]) {
    const repo = data(at + age);
    const ranking = await repo.rankings({ region: 'nagano' });
    const latest = await repo.latest(naganoIds[0]);
    assert.equal(latest.observation.snowfall24h.freshness, freshness);
    assert.equal(latest.observation.snowDepth.state, 'observed');
    assert.equal(latest.observation.snowDepth.value, 0);
    const dry = (await repo.latest(naganoIds[1])).observation.snowDepth;
    assert.equal(dry.value, null);
    assert.equal(dry.quality, 8);
    assert.equal(dry.state, 'no_phenomenon');
    assert.equal(dry.freshness, freshness);
    assert.equal(dry.sourceUrl, latest.observation.snowDepth.sourceUrl);
    assert.match(latest.observation.snowDepth.sourceUrl, /snc00_202611300000.csv$/);
    const ranks = freshness === 'stale' ? [] : [1,1,3];
    assert.deepEqual(ranking.rows.map(row => row.rank), ranks);
    assert.equal(ranking.eligible, ranks.length);
    assert.equal(ranking.total, nagano.length);
    assert.equal(ranking.excluded, nagano.length - ranks.length);
    if (ranks.length) {
      assert.equal(ranking.rows[0].observation.snowfall24h.quality, 5);
      assert.equal(ranking.rows[2].observation.snowfall24h.value, 0);
    }
  }
  const repo = data(at + 55*60_000);
  const recent = await repo.history(naganoIds[0], 336);
  assert.equal(recent.observations.length, 336);
  assert.deepEqual(recent.observations.slice(-3).map(row => row.snowfall24h.value), [3, null, 7]);
  assert.equal(recent.availableFrom, new Date(at-2*HOUR).toISOString());
  assert.equal(recent.availableTo, new Date(at).toISOString());
  assert.equal((await repo.latest(naganoIds[5])).observation.snowfall24h.freshness, 'out_of_season');
  assert.equal((await repo.latest(naganoIds[6])).observation.snowfall24h.freshness, 'missing');
  assert.equal((await repo.latest(naganoIds[6])).observation.snowfall24h.state, 'missing');
  assert.equal((await repo.history(naganoIds[6])).observations.length, 72);
  await assert.rejects(repo.history(naganoIds[0],337), RangeError);
  await assert.rejects(repo.rankings({limit:101}), RangeError);
  await assert.rejects(repo.rankings({region:'unmapped'}), RangeError);
});
