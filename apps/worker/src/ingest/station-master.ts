import {
  joinStationMasters, masterArchiveNames, masterDigest, masterSource, maxMasterBytes,
} from '@powdercrawl/snow-data/stations/master';
import { measureCron, measureD1, type CronUsage } from './usage';

async function download(name: string, usage: CronUsage) {
  const endpoint = new URL(name + '.zip', masterSource);
  usage.fetches++;
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(25_000) });
  if (!response.ok || !response.body) throw new Error(`JMA ${name} returned ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxMasterBytes) {
      await reader.cancel();
      throw new Error(`Oversized JMA ${name} archive`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  usage.files++;
  return bytes;
}

export function refreshStations(db: D1Database) {
  return measureCron('station_master', (usage, started) => updateMaster(db, usage, started));
}

async function updateMaster(db: D1Database, usage: CronUsage, started: number) {
  const archives = await Promise.allSettled(masterArchiveNames.map(name => download(name, usage)));
  const [ame, snow] = archives.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  const digest = await masterDigest([ame, snow]);
  const lookup = await measureD1(usage, db.prepare('SELECT digest FROM station_master WHERE id=1').all<{ digest: string }>());
  if (lookup.results[0]?.digest === digest) return { changed: false };
  const { version, stations } = joinStationMasters(ame, snow);
  usage.version = version;
  usage.stations = stations.length;
  const json = JSON.stringify(stations);
  const columns = Object.keys(stations[0]);
  const metadata = columns.filter(name => name !== 'id');
  const guard = 'EXISTS (SELECT 1 FROM station_master WHERE id=1 AND digest=?2 AND checked_at=?3)';
  // Taking the first/last eight digits also handles a DB seeded with a single shared date.
  await measureD1(usage, db.batch([
    db.prepare(`INSERT INTO station_master(id,digest,version,checked_at) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET digest=excluded.digest,version=excluded.version,checked_at=excluded.checked_at
      WHERE substr(excluded.version,1,8) >= substr(station_master.version,1,8)
        AND substr(excluded.version,-8) >= substr(station_master.version,-8)
        AND excluded.checked_at >= station_master.checked_at`).bind(digest, version, started),
    db.prepare(`INSERT INTO stations (${columns.join(',')},active)
      SELECT ${columns.map(name => `json_extract(value,'$.${name}')`).join(',')},1 FROM json_each(?1)
      WHERE ${guard} ON CONFLICT(id) DO UPDATE SET ${metadata.map(name => `${name}=excluded.${name}`).join(',')},active=1
      WHERE stations.active=0 OR (${metadata.join(',')}) IS NOT (${metadata.map(name => 'excluded.' + name).join(',')})`).bind(json, digest, started),
    db.prepare(`UPDATE stations SET active=0 WHERE active=1 AND id NOT IN
      (SELECT json_extract(value,'$.id') FROM json_each(?1)) AND ${guard}`).bind(json, digest, started),
  ]));
  return { changed: usage.rowsWritten > 0 };
}
