import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openRepositoryDatabase } from '../shared/repository-database.mjs';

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
const stations = db
  .prepare('SELECT name, name_en, longitude, latitude FROM stations WHERE is_active = 1 ORDER BY id')
  .all();
db.close();
await writeFile(
  new URL('stations.json', directory),
  JSON.stringify(stations.map(({ name, name_en, longitude, latitude }) => [name, name_en, longitude, latitude])),
);
