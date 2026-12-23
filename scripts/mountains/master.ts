import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeAreaInput, prefectures } from '@powdercrawl/snow-data/stations/regions';
import * as z from 'zod';
import { romanize } from '../../packages/snow-data/src/stations/romaji.ts';
import { csv, table } from '../catalog-csv.ts';
import { prefectures as jis } from '../prefectures.ts';
import { project } from '../ski-resorts/gsi.ts';
import type { DemPoint, DemSample } from './dem.ts';

const byName = new Map([...prefectures.values()].map((p) => [p.ja, p]));
const id = z.string().regex(/^mountain-(?!000000$)\d{6}$/);
const coordinate = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+(?:\.\d{1,6})?$/)
    .transform(Number)
    .pipe(z.number().min(min).max(max));
const coordinates = { longitude: coordinate(122, 154), latitude: coordinate(20, 46) };
const meters = z.int().min(-100).max(4000);
const height = z
  .literal('')
  .transform(() => null)
  .or(
    z
      .string()
      .regex(/^-?\d+$/)
      .transform(Number)
      .pipe(meters),
  );
const text = z
  .string()
  .min(1)
  .refine((s) => s.trim() === s && !/^[=+@-]|[|\p{C}\uFFFD]/u.test(s.normalize('NFKC')));
const kana = /^[ぁ-ゖー]+$/;
const list = (entry: z.ZodString, required = false) =>
  z
    .string()
    .transform((s) => (s ? s.split('|') : []))
    .pipe(z.array(entry).min(required ? 1 : 0));

const mountain = z.strictObject({
  mountain_id: id,
  name_ja: text,
  readings: list(z.string().regex(kana), true),
  aliases: list(text),
  prefectures: list(
    z.string().refine((s) => byName.has(s) && jis.includes(s), 'Unknown prefecture'),
    true,
  ),
  areas: list(text),
  ...coordinates,
  source_ref: z.string().regex(/^(?:gsi-major\/[1-9]\d*|gsi-natural\/15\/\d+\/\d+)$/),
  listed_elevation_m: height,
});
const extraNames = z.strictObject({
  mountain_id: id,
  aliases: list(text, true),
  evidence_url: z.url({ protocol: /^https$/ }),
});
const sample = z.strictObject({ mountain_id: id, ...coordinates, elevation_m: height });

type Mountain = z.infer<typeof mountain>;

function unique(values: string[], label: string) {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw Error(`Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

// Preserve the source spellings. Fold width, kana and small ke only for comparisons.
const key = (s: string) => normalizeAreaInput(s).replaceAll('ゖ', 'け');

export function readCatalog(root: string) {
  const rows = table(join(root, 'catalog.csv'), mountain);
  if (!rows.length) throw Error('Empty mountain catalog');
  unique(
    rows.map((r) => r.mountain_id),
    'mountain ID',
  );
  unique(
    rows.map((r) => `${r.longitude},${r.latitude}`),
    'coordinates',
  );
  unique(
    rows.filter((r) => r.source_ref.startsWith('gsi-major/')).map((r) => r.source_ref),
    'GSI number',
  );
  const byId = new Map(rows.map((r) => [r.mountain_id, r]));
  for (const { mountain_id, aliases } of table(join(root, 'aliases.csv'), extraNames)) {
    const row = byId.get(mountain_id);
    if (!row) throw Error(`Unknown mountain in aliases.csv: ${mountain_id}`);
    row.aliases.push(...aliases);
  }
  for (const r of rows) {
    if (r.source_ref.startsWith('gsi-major/') !== (r.listed_elevation_m !== null))
      throw Error(`Incomplete GSI summit record: ${r.mountain_id}`);
    if (r.listed_elevation_m === null) {
      const tile = project([r.longitude, r.latitude], 15).map(Math.floor).join('/');
      if (r.source_ref !== 'gsi-natural/15/' + tile) throw Error(`Wrong natural name tile: ${r.mountain_id}`);
    }
    unique(r.prefectures, `prefecture for ${r.mountain_id}`);
    unique(r.areas.map(key), `area for ${r.mountain_id}`);
    unique(r.readings.map(key), `reading for ${r.mountain_id}`);
    // A katakana name can be identical to its reading after folding.
    unique([...new Set([r.name_ja, ...r.readings].map(key)), ...r.aliases.map(key)], `alias for ${r.mountain_id}`);
  }
  return rows.sort((a, b) => a.mountain_id.localeCompare(b.mountain_id));
}

export function readSamples(root: string) {
  const samples = table(join(root, 'dem.csv'), sample);
  unique(
    samples.map((s) => s.mountain_id),
    'DEM sample',
  );
  return new Map(samples.map((s) => [s.mountain_id, s]));
}

export function sampleCsv(samples: DemSample[]) {
  for (const s of samples) {
    if (s.elevation_m !== null && !meters.safeParse(s.elevation_m).success)
      throw Error(`Invalid DEM elevation for ${s.mountain_id}: ${s.elevation_m}`);
  }
  return csv(samples, Object.keys(sample.shape));
}

export function samePoint(location: DemPoint, previous: DemSample | undefined) {
  return previous?.longitude === location.longitude && previous.latitude === location.latitude;
}

function spelling(reading: string) {
  const katakana = reading.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  // Two small-vowel spellings absent from the station list: ウェンシリ岳 and ホゥラ岳.
  const result = romanize(katakana.replaceAll('ウェ', 'we').replaceAll('ゥ', 'ウ'));
  if (!/^[A-Z][a-z]*$/.test(result)) throw Error(`Unhandled mountain reading: ${reading}`);
  return result;
}

export function generateMaster(rows: Mountain[], samples: Map<string, DemSample>) {
  const unused = new Set(samples.keys());
  const records = rows.map((r) => {
    const { mountain_id, name_ja, readings, aliases, areas, longitude, latitude, source_ref } = r;
    const prefs = r.prefectures.map((name) => byName.get(name)!);
    const roman = [...readings, ...aliases.filter((s) => kana.test(s))].map(spelling);
    let elevation_m = r.listed_elevation_m;
    const summit = elevation_m !== null;
    if (!summit) {
      const dem = samples.get(mountain_id);
      if (!dem || !samePoint(r, dem))
        throw Error(
          `Missing or stale DEM sample: ${mountain_id}. Review npm run mountains -- sample, then repeat with --write`,
        );
      unused.delete(mountain_id);
      elevation_m = dem.elevation_m;
    }
    return {
      mountain_id,
      name_ja,
      readings: readings.join('|'),
      aliases: aliases.join('|'),
      romaji: [...new Set(roman)].join('|'),
      prefecture_ids: prefs.map((p) => p.id).join('|'),
      prefecture_codes: prefs.map((p) => String(jis.indexOf(p.ja) + 1).padStart(2, '0')).join('|'),
      region_ids: [...new Set(prefs.map((p) => p.regionId))].join('|'),
      areas: areas.join('|'),
      point_type: summit ? 'summit' : 'representative',
      longitude,
      latitude,
      elevation_m,
      elevation_source: summit ? 'gsi-major' : elevation_m === null ? '' : 'gsi-dem10b',
      source_ref,
    };
  });
  if (unused.size) throw Error(`Unexpected DEM sample: ${unused.values().next().value}`);
  return { records, master: csv(records, Object.keys(records[0])) };
}

export function validateMaster(root: string) {
  const { master, records } = generateMaster(readCatalog(root), readSamples(root));
  if (!readFileSync(join(root, 'master.csv')).equals(Buffer.from(master)))
    throw Error('Mountain master differs from its inputs. Review npm run mountains -- generate');
  return records;
}
