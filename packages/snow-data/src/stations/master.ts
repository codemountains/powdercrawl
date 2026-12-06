import { unzipSync } from 'fflate';
import { sha256Hex } from '../digest.ts';
import { prefectures } from './regions.ts';
import { romanize } from './romaji.ts';

export const masterSource = 'https://www.jma.go.jp/jma/kishou/know/amedas/kaisetsu.html';
export const masterArchiveNames = ['ame_master', 'snow_master'] as const;
export const maxMasterBytes = 2 * 1024 * 1024;

export interface SensorSite {
  address: string;
  latitude: number;
  longitude: number;
  elevation: number;
}
export type SensorSites = Partial<Record<'temperature' | 'wind', SensorSite>>;

export interface StationRecord {
  id: string;
  snow_id: string | null;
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
  sensor_sites: string | null;
}

function readMaster(bytes: Uint8Array, basename: string) {
  const pattern = new RegExp('^' + basename + '_(\\d{8})\\.csv$');
  const files = unzipSync(bytes, {
    filter(file) {
      return pattern.test(file.name) && file.originalSize <= maxMasterBytes;
    },
  });
  const names = Object.keys(files);
  if (names.length !== 1) throw new Error(`Unexpected ${basename} archive`);
  const content = new TextDecoder('shift_jis', { fatal: true, ignoreBOM: false }).decode(files[names[0]]);
  // These two JMA files are one record per line, with comma-delimited fields.
  const records = content
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => {
      const fields: string[] = [];
      for (const match of (line + ',').matchAll(/(?:"((?:[^"]|"")*)"|([^,"]*)),/gy)) {
        fields.push(match[1] !== undefined ? match[1].replace(/""/g, '"') : match[2]);
      }
      return fields;
    });
  const [header, ...rows] = records;
  const essential = [
    '観測所番号',
    '観測所名',
    'ｶﾀｶﾅ名',
    '所在地',
    '都府県振興局',
    '緯度(度)',
    '緯度(分)',
    '経度(度)',
    '経度(分)',
    '海面上の高さ(ｍ)',
  ];
  if (basename === 'ame_master') essential.push('備考1', '備考2', '種類');
  if (!rows.length || essential.some((column) => !header.includes(column)))
    throw new Error(`Unexpected ${basename} columns`);
  return {
    version: pattern.exec(names[0])![1],
    rows: rows.map((row) => {
      if (row.length !== header.length) throw new Error(`Invalid ${basename} record`);
      return Object.fromEntries(header.map((key, index) => [key, row[index].trim()]));
    }),
  };
}

function numeric(text: string, min: number, max: number) {
  const value = Number(text);
  if (!text || !Number.isFinite(value) || value < min || value > max)
    throw new Error('Invalid station coordinates or elevation');
  return value;
}

function location(row: Record<string, string>): SensorSite {
  return {
    address: row['所在地'],
    latitude: numeric(row['緯度(度)'], 0, 90) + numeric(row['緯度(分)'], 0, 59.99) / 60,
    longitude: numeric(row['経度(度)'], 0, 180) + numeric(row['経度(分)'], 0, 59.99) / 60,
    elevation: numeric(row['海面上の高さ(ｍ)'], -500, 4000),
  };
}

function elementsAt(type: string, note: string) {
  // Blank or dash denotes the ordinary instrument set; the notes can list inclusions or exclusions.
  const observes = (element: string) =>
    !note || note === '－' || (note.endsWith('を除く') ? !note.includes(element) : note.includes(element));
  const elements = [];
  if (observes('雨')) elements.push('precipitation');
  if (type !== '雨' && observes('気温')) elements.push('temperature');
  if (type !== '雨' && observes('風')) elements.push('wind');
  return elements;
}

export function joinStationMasters(ameZip: Uint8Array, snowZip: Uint8Array) {
  const ame = readMaster(ameZip, masterArchiveNames[0]);
  const snow = readMaster(snowZip, masterArchiveNames[1]);
  const snowById = new Map(snow.rows.map((row) => [row['観測所番号'], row]));
  if (snowById.size !== snow.rows.length) throw new Error('Duplicate snow station number');
  const groups = new Map<string, typeof ame.rows>();
  for (const row of ame.rows) {
    const id = row['観測所番号'];
    const rows = groups.get(id);
    if (rows) rows.push(row);
    else groups.set(id, [row]);
  }
  const stations: StationRecord[] = [];
  const matched = new Set<string>();
  for (const [id, rows] of groups) {
    if (!/^\d{5}$/.test(id)) throw new Error(`Invalid station number ${id}`);
    const snowRows = rows.filter((row) => /^\d{5}$/.test(row['備考1']));
    const snowId: string | null = snowRows[0]?.['備考1'] ?? null;
    const rainRow = rows.find((row) => elementsAt(row['種類'], row['備考2']).includes('precipitation'));
    let site = rainRow ?? rows.find((row) => elementsAt(row['種類'], row['備考2']).length > 0);
    const elements = new Set<string>();
    if (snowId) {
      if (matched.has(snowId) || snowRows.some((row) => row['備考1'] !== snowId))
        throw new Error(`Ambiguous station number ${id}`);
      matched.add(snowId);
      site = snowById.get(snowId);
      if (!site) throw new Error(`Unmatched snow station ${snowId}`);
      elements.add('snow_depth');
    }
    if (!site) continue;
    // Search and permalinks use a single station number, even when an instrument is at a separate address.
    const primary = location(site);
    const sensorSites: SensorSites = {};
    for (const row of rows) {
      for (const element of elementsAt(row['種類'], row['備考2'])) {
        elements.add(element);
        if (element === 'temperature' || element === 'wind') {
          const sensor = location(row);
          if (
            sensor.address !== primary.address ||
            sensor.latitude !== primary.latitude ||
            sensor.longitude !== primary.longitude ||
            sensor.elevation !== primary.elevation
          )
            sensorSites[element] = sensor;
        }
      }
    }
    // JMA prefixes 11 through 24 represent Hokkaido's subprefectures.
    const pref = prefectures.get(Number(id.slice(0, 2)) <= 24 ? '北海道' : site['都府県振興局']);
    if (!pref) throw new Error(`Unknown prefecture for station ${id}`);
    const kana = site['ｶﾀｶﾅ名'].normalize('NFKC');
    const station = {
      id,
      snow_id: snowId,
      name: site['観測所名'],
      kana,
      name_en: romanize(kana),
      ...primary,
      prefecture_id: pref.id,
      region_id: pref.regionId,
      elements: JSON.stringify([...elements]),
      sensor_sites: Object.keys(sensorSites).length
        ? JSON.stringify({ temperature: sensorSites.temperature, wind: sensorSites.wind })
        : null,
    };
    stations.push(station);
  }
  if (!stations.length || matched.size !== snowById.size) throw new Error('Unmatched snow master records');
  // Archives may change independently. Record both dates after validating the complete ID join.
  return { version: ame.version + '/' + snow.version, stations: stations.sort((a, b) => a.id.localeCompare(b.id)) };
}

export async function masterDigest(archives: Uint8Array<ArrayBuffer>[]) {
  const hashes = await Promise.all(archives.map(sha256Hex));
  return hashes.join('/');
}
