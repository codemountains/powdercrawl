import { unzipSync } from 'fflate';
import { prefectures } from './regions';
import { romanize } from './romaji';

export const masterSource = 'https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html';
const archives = ['ame_master', 'snow_master'] as const;
const maxBytes = 2 * 1024 * 1024;

export interface StationRecord {
  id: string;
  snow_id: string;
  name: string;
  kana: string;
  name_en: string;
  address: string;
  latitude: number;
  longitude: number;
  elevation: number;
  prefecture_id: string;
  region_id: string;
  elements: string;
}

function readMaster(bytes: Uint8Array, basename: string) {
  const pattern = new RegExp('^' + basename + '_(\\d{8})\\.csv$');
  const files = unzipSync(bytes, { filter(file) {
    return pattern.test(file.name) && file.originalSize <= maxBytes;
  } });
  const names = Object.keys(files);
  if (names.length !== 1) throw new Error(`Unexpected ${basename} archive`);
  const content = new TextDecoder('shift_jis', { fatal: true, ignoreBOM: false }).decode(files[names[0]]);
  // These two JMA files are one record per line, with comma-delimited fields.
  const records = content.trimEnd().split(/\r?\n/).map(line => {
    const fields: string[] = [];
    for (const match of (line + ',').matchAll(/(?:"((?:[^"]|"")*)"|([^,"]*)),/gy)) {
      fields.push(match[1] !== undefined ? match[1].replace(/""/g, '"') : match[2]);
    }
    return fields;
  });
  const [header, ...rows] = records;
  const essential = ['観測所番号', '観測所名', 'ｶﾀｶﾅ名', '所在地', '都府県振興局', '緯度(度)', '緯度(分)', '経度(度)', '経度(分)', '海面上の高さ(ｍ)'];
  if (basename === 'ame_master') essential.push('備考1', '備考2', '種類');
  if (!rows.length || essential.some(column => !header.includes(column))) throw new Error(`Unexpected ${basename} columns`);
  return {
    version: pattern.exec(names[0])![1],
    rows: rows.map(row => {
      if (row.length !== header.length) throw new Error(`Invalid ${basename} record`);
      return Object.fromEntries(header.map((key, index) => [key, row[index].trim()]));
    }),
  };
}

function numeric(text: string, min: number, max: number) {
  const value = Number(text);
  if (!text || !Number.isFinite(value) || value < min || value > max) throw new Error('Invalid station coordinates or elevation');
  return value;
}

function elementsAt(type: string, note: string) {
  // The hourly sources cover snow, precipitation, temperature and wind.
  const elements = ['snow_depth'];
  const partial = /^(気温|風|雨)/.test(note);
  if (!partial || note.includes('雨')) elements.push('precipitation');
  if (type !== '雨') {
    if (!partial || note.includes('気温')) elements.push('temperature');
    if (!partial || note.includes('風')) elements.push('wind');
  }
  return elements;
}

export function joinStationMasters(ameZip: Uint8Array, snowZip: Uint8Array) {
  const ame = readMaster(ameZip, archives[0]);
  const snow = readMaster(snowZip, archives[1]);
  const snowById = new Map(snow.rows.map(row => [row['観測所番号'], row]));
  if (snowById.size !== snow.rows.length) throw new Error('Duplicate snow station number');
  const stations: StationRecord[] = [];
  const byId = new Map<string, StationRecord>();
  const matched = new Set<string>();
  for (const row of ame.rows) {
    const snowId = row['備考1'];
    if (!/^\d{5}$/.test(snowId)) continue;
    const site = snowById.get(snowId);
    if (!site) throw new Error(`Unmatched snow station ${snowId}`);
    const id = row['観測所番号'];
    const elements = elementsAt(row['種類'], row['備考2']);
    const existing = byId.get(id);
    // A JMA station can report wind and temperature from different sites (e.g. Kochi).
    if (existing?.snow_id === snowId) {
      existing.elements = JSON.stringify([...new Set([...JSON.parse(existing.elements), ...elements])]);
      continue;
    }
    if (!/^\d{5}$/.test(id) || existing || matched.has(snowId)) throw new Error(`Ambiguous station number ${id}`);
    matched.add(snowId);
    // JMA prefixes 11 through 24 represent Hokkaido's subprefectures.
    const pref = prefectures.get(Number(id.slice(0, 2)) <= 24 ? '北海道' : site['都府県振興局']);
    if (!pref) throw new Error(`Unknown prefecture for station ${id}`);
    const kana = site['ｶﾀｶﾅ名'].normalize('NFKC');
    const station = {
      id, snow_id: snowId, name: site['観測所名'], kana, name_en: romanize(kana),
      address: site['所在地'], latitude: numeric(site['緯度(度)'], 0, 90) + numeric(site['緯度(分)'], 0, 59.99) / 60,
      longitude: numeric(site['経度(度)'], 0, 180) + numeric(site['経度(分)'], 0, 59.99) / 60,
      elevation: numeric(site['海面上の高さ(ｍ)'], -500, 4000),
      prefecture_id: pref.id, region_id: pref.regionId, elements: JSON.stringify(elements),
    };
    stations.push(station);
    byId.set(id, station);
  }
  if (!stations.length || matched.size !== snowById.size) throw new Error('Unmatched snow master records');
  // Archives may change independently. Record both dates after validating the complete ID join.
  return { version: ame.version + '/' + snow.version, stations: stations.sort((a, b) => a.id.localeCompare(b.id)) };
}

export async function masterDigest(archives: Uint8Array<ArrayBuffer>[]) {
  const hashes = await Promise.all(archives.map(async bytes => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }));
  return hashes.join('/');
}

async function download(name: string) {
  const endpoint = new URL(name + '.zip', masterSource);
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(25_000) });
  if (!response.ok || !response.body) throw new Error(`JMA ${name} returned ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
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
  return bytes;
}

export async function refreshStations(db: D1Database) {
  const started = Date.now();
  const [ame, snow] = await Promise.all(archives.map(download));
  const digest = await masterDigest([ame, snow]);
  const lookup = await db.prepare('SELECT digest FROM station_master WHERE id=1').all<{ digest: string }>();
  const usage = { operation: 'station_master', rowsRead: lookup.meta.rows_read, rowsWritten: 0,
    fetches: archives.length, d1Statements: 1, r2Gets: 0, r2Puts: 0, bytesStored: 0 };
  if (lookup.results[0]?.digest === digest) {
    console.log(JSON.stringify(usage));
    return { changed: false };
  }
  const { version, stations } = joinStationMasters(ame, snow);
  const json = JSON.stringify(stations);
  const columns = Object.keys(stations[0]);
  const metadata = columns.filter(name => name !== 'id');
  const guard = 'EXISTS (SELECT 1 FROM station_master WHERE id=1 AND digest=?2 AND checked_at=?3)';
  // Taking the first/last eight digits also handles a DB seeded with a single shared date.
  const writes = await db.batch([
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
  ]);
  for (const { meta } of writes) {
    usage.d1Statements++;
    usage.rowsRead += meta.rows_read;
    usage.rowsWritten += meta.rows_written;
  }
  console.log(JSON.stringify({ ...usage, version, stations: stations.length }));
  return { changed: usage.rowsWritten > 0 };
}
