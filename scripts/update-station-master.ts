import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  joinStationMasters,
  masterArchiveNames,
  masterDigest,
  masterSource,
  maxMasterBytes,
  type StationRecord,
} from '@powdercrawl/snow-data/stations/master';
import { fetchJma, readBounded } from '../apps/worker/src/ingest/shared/fetch.ts';
import { openRepositoryDatabase } from './repository-database.mjs';

function sql(value: string | number | null) {
  if (value === null) return 'NULL';
  return typeof value === 'number' ? String(value) : "'" + value.replaceAll("'", "''") + "'";
}

function sameStation(previous: StationRecord, station: StationRecord) {
  return (Object.keys(station) as (keyof StationRecord)[]).every((key) => {
    // A station may have multiple source rows. The order of its observed elements is immaterial.
    if (key === 'elements')
      return (
        JSON.stringify(JSON.parse(previous.elements).sort()) === JSON.stringify(JSON.parse(station.elements).sort())
      );
    return previous[key] === station[key];
  });
}

export async function updateStationMaster(
  directory: string,
  ame: Uint8Array<ArrayBuffer>,
  snow: Uint8Array<ArrayBuffer>,
) {
  const { version, stations } = joinStationMasters(ame, snow);
  const { db, migrations } = openRepositoryDatabase(directory);
  try {
    const previous = new Map<string, StationRecord>(
      db
        .prepare('SELECT * FROM stations WHERE is_active=1 ORDER BY id')
        .all()
        .map((row) => [row.id, row]),
    );
    const changed: StationRecord[] = [];
    for (const station of stations) {
      const old = previous.get(station.id);
      if (!old || !sameStation(old, station)) changed.push(station);
      previous.delete(station.id);
    }
    const retired = [...previous.keys()];
    if (!changed.length && !retired.length) return;

    const baseline = db.prepare('SELECT version FROM station_master WHERE id=1').get().version;
    // Each source can advance independently; old seeds only stored one date for both files.
    if (version.slice(0, 8) < baseline.slice(0, 8) || version.slice(-8) < baseline.slice(-8)) {
      throw new Error(`Refusing older JMA master ${version}; repository has ${baseline}`);
    }
    const digest = await masterDigest([ame, snow]);
    const statements = [`-- JMA station lists: ${masterSource}`, `-- Effective dates (AMeDAS/snow): ${version}`];
    const columns = Object.keys(stations[0]);
    const assignments = columns.filter((column) => column !== 'id').map((column) => `${column}=excluded.${column}`);
    // Batches stay within D1's SQL statement size limit even when many stations change together.
    for (let start = 0; start < changed.length; start += 50) {
      const rows = changed.slice(start, start + 50).map((station) => `(${Object.values(station).map(sql).join(',')})`);
      statements.push(
        `INSERT INTO stations(${columns.join(',')}) VALUES\n${rows.join(',\n')}\nON CONFLICT(id) DO UPDATE SET ${assignments.join(',')},is_active=1;`,
      );
    }
    if (retired.length) statements.push(`UPDATE stations SET is_active=0 WHERE id IN (${retired.map(sql).join(',')});`);
    statements.push(
      `UPDATE station_master SET digest=${sql(digest)},version=${sql(version)},checked_at=unixepoch()*1000 WHERE id=1;`,
    );
    const migration = statements.join('\n') + '\n';
    db.exec(migration);
    const number = parseInt(migrations.at(-1), 10) + 1;
    const filename = `${String(number).padStart(4, '0')}_station_master.sql`;
    await writeFile(join(directory, filename), migration, { flag: 'wx' });
    console.log(`${filename}: ${changed.length} new or changed, ${retired.length} retired stations.`);
    return filename;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const [ame, snow] = await Promise.all(
    masterArchiveNames.map(async (name) => {
      const response = await fetchJma(new URL(`${name}.zip`, masterSource));
      if (!response.ok || !response.body) throw new Error(`JMA ${name} returned ${response.status}`);
      return readBounded(response.body, maxMasterBytes, `Oversized JMA ${name} archive`);
    }),
  );
  const migration = await updateStationMaster(fileURLToPath(new URL('../migrations/', import.meta.url)), ame, snow);
  if (!migration) console.log('No changes to the active Powdercrawl stations.');
}
