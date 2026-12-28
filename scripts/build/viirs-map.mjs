import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { areaByName, normalizeAreaInput } from '@powdercrawl/snow-data/stations/regions';
import { openRepositoryDatabase } from '../shared/repository-database.mjs';
import { records } from './place-search.mjs';

const directory = new URL('../../apps/worker/public/viirs/', import.meta.url);
const vendor = new URL('maplibre/', directory);
await mkdir(vendor, { recursive: true });
const library = new URL('../../node_modules/maplibre-gl/', import.meta.url);
for (const file of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']) {
  await copyFile(new URL('dist/' + file, library), new URL(file, vendor));
}
await copyFile(new URL('LICENSE.txt', library), new URL('LICENSE.txt', vendor));

// Supply labels from the existing JMA master without sending the map viewport to another provider.
const { db } = openRepositoryDatabase(fileURLToPath(new URL('../../migrations/', import.meta.url)));
const stations = db.prepare('SELECT * FROM stations WHERE is_active = 1 ORDER BY id').all();
db.close();
await writeFile(
  new URL('stations.json', directory),
  JSON.stringify(stations.map(({ name, name_en, longitude, latitude }) => [name, name_en, longitude, latitude])),
);

// Keep the larger search catalog separate from the labels needed on every map.
const places = [];
function add(names, name, type, position, prefectureIds, english) {
  const areas = prefectureIds.split('|').map((id) => areaByName(id));
  const ja = areas.map((area) => area.ja).join('・');
  const en = areas.map((area) => area.en).join(', ');
  // Ignore spaces and middle dots inside names such as グラン・ヒラフ. Tabs still delimit spellings.
  places.push([names.replace(/[ ・]/g, ''), name, type, ...position, ja, en, ...(english ? [english] : [])]);
}
for (const { id, name, name_en, kana, latitude, longitude, elevation, prefecture_id } of stations) {
  const names = [name, kana, name_en, id].map(normalizeAreaInput).join('\t');
  add(names, name, 'station', [latitude, longitude, elevation], prefecture_id, name_en);
}
// Use the same primary point as nearby snow (upper slope for a ski resort).
for (const { names, prefectureIds, detail } of records.values()) {
  const [name, , type, position] = detail;
  add(names, name, type, position, prefectureIds);
}
await writeFile(new URL('places.json', directory), JSON.stringify(places));
