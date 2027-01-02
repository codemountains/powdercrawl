import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { areaByName, normalizeAreaInput } from '@powdercrawl/snow-data/stations/regions';
import { parse } from 'csv-parse/sync';
import { prefectures } from '../shared/prefectures.ts';
import './live-cameras.mjs';

const input = (file) => readFileSync(new URL('../../data/' + file, import.meta.url), 'utf8');
const master = (name) => parse(input(name + '/master.csv'), { columns: true, bom: true });
const municipalities = JSON.parse(input('ski-resorts/municipalities.json'));
export const records = new Map();

function add(id, spellings, prefectureIds, detail) {
  if (records.has(id)) throw Error('Duplicate place ID: ' + id);
  const names = [detail[0], ...spellings].filter(Boolean).map(normalizeAreaInput);
  // Normalization folds whitespace to spaces. A tab keeps a match inside one spelling.
  records.set(id, { names: [...new Set(names)].join('\t'), prefectureIds, detail });
}

function position(row, prefix = '') {
  const latitude = row[prefix + 'latitude'];
  const longitude = row[prefix + 'longitude'];
  const elevation = row[prefix + 'elevation_m'];
  if (!latitude || !longitude) throw Error('Missing coordinates for ' + row.name_ja);
  return [Number(latitude), Number(longitude), elevation === '' ? null : Number(elevation)];
}

// The Detail tuple in place-index.ts avoids repeating field names for every point.
for (const row of master('mountains')) {
  const spellings = [row.readings, row.aliases, row.romaji].flatMap((list) => list.split('|'));
  add(row.mountain_id, spellings, row.prefecture_ids, [row.name_ja, row.areas, row.point_type, position(row)]);
}

for (const row of master('ski-resorts')) {
  if (row.status !== 'verified' && row.status !== 'estimated') continue;
  const municipality = municipalities[row.municipality_code];
  const prefecture = areaByName(prefectures[Number(row.prefecture_code) - 1]);
  if (!municipality || !prefecture || row.point_count !== '2') throw Error('Invalid resort: ' + row.resort_id);
  add(row.resort_id, [], prefecture.id, [
    row.name_ja,
    municipality,
    row.status,
    position(row, 'upper_'),
    position(row, 'base_'),
  ]);
}

// Keep the columns parallel and in ID order. The Worker only parses the records on the requested page.
const ids = [...records.keys()].sort();
const output = new URL('../../packages/snow-data/src/query/place-index.json', import.meta.url);
const index = {
  ids: ids.join('\n'),
  names: ids.map((id) => records.get(id).names).join('\n'),
  prefectures: ids.map((id) => records.get(id).prefectureIds).join('\n'),
  details: ids.map((id) => JSON.stringify(records.get(id).detail)).join('\n'),
};
const content = JSON.stringify(index);
if (!existsSync(output) || readFileSync(output, 'utf8') !== content) writeFileSync(output, content);
console.log('Indexed ' + records.size + ' mountains and ski resorts.');
