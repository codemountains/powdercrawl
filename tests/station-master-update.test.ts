import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { obsdlStations } from '@powdercrawl/snow-data/stations/obsdl';
import { unzipSync, zipSync } from 'fflate';
import { openRepositoryDatabase } from '../scripts/repository-database.mjs';
import { updateStationMaster } from '../scripts/update-station-master.ts';

const migrations = new URL('../migrations/', import.meta.url);
const ame = readFileSync(new URL('./fixtures/master/ame_master.zip', import.meta.url));
const snow = readFileSync(new URL('./fixtures/master/snow_master.zip', import.meta.url));

test('each active snow station has a distinct historical download ID and CSV location', (t) => {
  const { db } = openRepositoryDatabase(fileURLToPath(migrations));
  t.after(() => db.close());
  const ids = new Set(obsdlStations.map((s) => s.id));
  assert.equal(ids.size, obsdlStations.length);
  assert.equal(new Set(obsdlStations.map((s) => s.obsdlId)).size, ids.size);
  assert.equal(new Set(obsdlStations.map((s) => s.area + '/' + s.name)).size, ids.size);
  const active = db.prepare('SELECT id FROM stations WHERE is_active=1 AND snow_id IS NOT NULL').all();
  assert.deepEqual(
    active.filter((s) => !ids.has(s.id)),
    [],
  );
});

// Preserve the Shift_JIS bytes while changing row order or an ASCII field in a JMA fixture.
function revise(archive: Buffer, date: string, edit: (rows: string[]) => string[]) {
  const [[name, bytes]] = Object.entries(unzipSync(archive));
  const [header, ...rows] = Buffer.from(bytes).toString('latin1').trimEnd().split('\r\n');
  const csv = [header, ...edit(rows), ''].join('\r\n');
  return zipSync({ [name.replace('20260324', date)]: Buffer.from(csv, 'latin1') });
}

function fixtureMigrations(t: TestContext, setup: string) {
  const tmp = fileURLToPath(new URL('../.tmp/', import.meta.url));
  mkdirSync(tmp, { recursive: true });
  const dir = mkdtempSync(join(tmp, 'station-master-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const name of names) {
    copyFileSync(new URL(name, migrations), join(dir, name));
  }
  const next = String(parseInt(names.at(-1)!, 10) + 1).padStart(4, '0');
  writeFileSync(join(dir, next + '_fixture.sql'), setup);
  return dir;
}

test('archive publication, row order and unused JMA columns produce no station update', async (t) => {
  const dir = fixtureMigrations(
    t,
    "UPDATE stations SET is_active = id IN ('48141', '74182', '13011', '36846', '50066');",
  );
  const files = readdirSync(dir).sort();
  const republishedAme = revise(ame, '20260401', (rows) =>
    rows.reverse().map((row) => row.replace(',9.9,3,', ',10.0,3,')),
  );
  const republishedSnow = revise(snow, '20260402', (rows) => rows.reverse());
  assert.equal(await updateStationMaster(dir, republishedAme, republishedSnow), undefined);
  assert.deepEqual(readdirSync(dir).sort(), files);
});

test('station migrations update metadata, add, retire and reactivate sites, and converge when rerun', async (t) => {
  const dir = fixtureMigrations(
    t,
    `
    UPDATE stations SET is_active = id IN ('11016', '48141');
    DELETE FROM stations WHERE id IN ('74182', '13011');
    UPDATE stations SET elevation = 702 WHERE id = '48141';
  `,
  );
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const name of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, name), 'utf8'));
  const active = db.prepare('SELECT id, name_en, elevation FROM stations WHERE is_active = 1 ORDER BY id');
  const rainSites = [
    ['13011', 'Horonobe', 5],
    ['36846', 'Onahama', 3],
  ];
  const hakuba = ['48141', 'Hakuba', 703];
  const fuji = ['50066', 'Fujisan', 3775];
  const kochi = ['74182', 'Kochi', 1];
  const stations = () => active.all().map((row) => [row.id, row.name_en, row.elevation]);

  async function apply(ameZip: Uint8Array<ArrayBuffer>, snowZip: Uint8Array<ArrayBuffer>) {
    const migration = await updateStationMaster(dir, ameZip, snowZip);
    assert.ok(migration);
    db.exec(readFileSync(join(dir, migration), 'utf8'));
    assert.equal(await updateStationMaster(dir, ameZip, snowZip), undefined);
  }

  await apply(ame, snow);
  assert.deepEqual(stations(), [...rainSites, hakuba, fuji, kochi]);
  assert.deepEqual(
    db
      .prepare('SELECT id FROM stations WHERE active=1 ORDER BY id')
      .all()
      .map((row) => row.id),
    [hakuba[0], kochi[0]],
  );
  assert.equal(db.prepare("SELECT is_active FROM stations WHERE id = '11016'").get()?.is_active, 0);

  // Hakuba is the first row in both archive excerpts.
  await apply(
    revise(ame, '20260410', (rows) => rows.slice(1)),
    revise(snow, '20260410', (rows) => rows.slice(1)),
  );
  assert.deepEqual(stations(), [...rainSites, fuji, kochi]);
  assert.equal(db.prepare("SELECT is_active FROM stations WHERE id = '48141'").get()?.is_active, 0);
  await apply(
    revise(ame, '20260411', (rows) => rows),
    revise(snow, '20260411', (rows) => rows),
  );
  assert.deepEqual(stations(), [...rainSites, hakuba, fuji, kochi]);

  // Comparing both effective dates prevents a stale AMeDAS ZIP from rolling back one half of the join.
  const files = readdirSync(dir).sort();
  const newerSnow = revise(snow, '20260412', (rows) => rows.map((row) => row.replace(',703,', ',705,')));
  await assert.rejects(updateStationMaster(dir, ame, newerSnow));
  assert.deepEqual(readdirSync(dir).sort(), files);
});
