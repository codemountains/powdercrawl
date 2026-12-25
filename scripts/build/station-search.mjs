import { copyFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { areaByName, areaSearchNames } from '@powdercrawl/snow-data/stations/regions';
import * as pagefind from 'pagefind';
import { localPath } from '../../apps/worker/src/web/model.ts';
import { openRepositoryDatabase } from '../shared/repository-database.mjs';

const { db } = openRepositoryDatabase(fileURLToPath(new URL('../../migrations/', import.meta.url)));
const stations = db.prepare('SELECT * FROM stations WHERE is_active = 1 ORDER BY id').all();
db.close();

function municipality(address) {
  // JMA addresses start with a district and town/village, a city, or a Tokyo ward.
  const town = address.match(/^[^市区]+?市?郡(.+?[町村])/)?.[1];
  return town ?? address.match(/^(.+?[市区])/)?.[1] ?? address;
}

function checkErrors({ errors }) {
  if (errors.length) throw new Error(errors.join('\n'));
}

try {
  const created = await pagefind.createIndex();
  checkErrors(created);
  for (const station of stations) {
    const prefecture = areaByName(station.prefecture_id);
    const town = municipality(station.address);
    const elements = JSON.parse(station.elements);
    const hiragana = station.kana.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
    const content = [
      station.id,
      station.name,
      station.kana,
      hiragana,
      station.name_en,
      town,
      station.address,
      ...areaSearchNames(station.prefecture_id),
      ...areaSearchNames(station.region_id),
    ]
      .join(' ')
      .normalize('NFKC');
    for (const language of ['ja', 'en']) {
      checkErrors(
        await created.index.addCustomRecord({
          url: localPath('/stations/' + station.id, language),
          language,
          content,
          meta: {
            title: language === 'ja' ? station.name : station.name_en,
            location: language === 'ja' ? prefecture.ja + town : town + ', ' + prefecture.en,
            elevation: String(station.elevation),
            observations: [
              ...(elements.includes('snow_depth') ? [language === 'ja' ? '積雪深・降雪量' : 'Snow'] : []),
              ...(elements.includes('precipitation') ? [language === 'ja' ? '降水量' : 'Precipitation'] : []),
              ...(elements.includes('temperature') ? [language === 'ja' ? '気温' : 'Temperature'] : []),
              ...(elements.includes('wind') ? [language === 'ja' ? '風向・風速' : 'Wind'] : []),
            ].join(language === 'ja' ? '、' : ', '),
          },
        }),
      );
    }
  }
  const outputPath = fileURLToPath(new URL('../../apps/worker/public/pagefind/', import.meta.url));
  // Pagefind retains obsolete fragments in an existing output directory.
  await rm(outputPath, { recursive: true, force: true });
  checkErrors(await created.index.writeFiles({ outputPath }));
  // The site serves Pagefind's generated bundle, so its MIT notice ships alongside it.
  await copyFile(
    new URL('../../node_modules/pagefind/LICENSE/LICENSE', import.meta.url),
    new URL('../../apps/worker/public/pagefind/LICENSE.txt', import.meta.url),
  );
  console.log(`Indexed ${stations.length} stations in Japanese and English.`);
} finally {
  await pagefind.close();
}
