import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { normalizeAreaInput, prefectures } from '@powdercrawl/snow-data/stations/regions';
import { parse } from 'csv-parse/sync';
import * as z from 'zod';
import { readBounded } from '../../apps/worker/src/ingest/shared/fetch.ts';
import { csv } from '../shared/catalog-csv.ts';
import { prefectures as jis } from '../shared/prefectures.ts';
import { checksum, project } from '../ski-resorts/gsi.ts';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const release = z.strictObject({
  repository: z.literal('https://github.com/codemountains/mountainset-jp'),
  tag: z.string().regex(/^v\d{4}\.(0[1-9]|1[0-2])\.[1-9]\d*$/),
  schema_version: z.literal(1),
  sha256: digest,
  master_sha256: digest,
});

function source(root: string) {
  return release.parse(JSON.parse(readFileSync(join(root, 'source-versions.json'), 'utf8')));
}

const metadata = z.object({
  name: z.literal('MountainSet JP'),
  version: z.string(),
  schema_version: z.int(),
  points: z.int().positive(),
  summits: z.int().nonnegative(),
  representatives: z.int().nonnegative(),
  missing_elevations: z.int().nonnegative(),
  csv: z.object({
    columns: z.array(z.string()),
    encoding: z.literal('UTF-8'),
    list_separator: z.literal('|'),
    missing: z.literal(''),
  }),
});

const coordinate = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+(?:\.\d{1,6})?$/)
    .transform(Number)
    .pipe(z.number().min(min).max(max));
const text = z
  .string()
  .min(1)
  .refine((s) => s.trim() === s && !/^[=+@-]|[|\p{C}\uFFFD]/u.test(s.normalize('NFKC')));
const list = (entry: z.ZodString, required = false) =>
  z
    .string()
    .transform((s) => (s ? s.split('|') : []))
    .pipe(z.array(entry).min(required ? 1 : 0));

const byId = new Map([...prefectures.values()].map((p) => [p.id, p]));

// This order is the Powdercrawl master contract. Upstream can reorder or add columns.
const mountain = z.object({
  mountain_id: z.string().regex(/^mountain-(?!000000$)\d{6}$/),
  name_ja: text,
  readings: list(z.string().regex(/^[ぁ-ゖー]+$/), true),
  aliases: list(text),
  romaji: list(z.string().regex(/^[A-Z][a-z]*$/), true),
  prefecture_ids: list(
    z.string().refine((s) => byId.has(s)),
    true,
  ),
  prefecture_codes: z.string().regex(/^\d{2}(\|\d{2})*$/),
  region_ids: z.string().regex(/^[a-z]+(\|[a-z]+)*$/),
  areas: list(text),
  point_type: z.enum(['summit', 'representative']),
  longitude: coordinate(122, 154),
  latitude: coordinate(20, 46),
  elevation_m: z
    .literal('')
    .transform(() => null)
    .or(
      z
        .string()
        .regex(/^-?\d+$/)
        .transform(Number)
        .pipe(z.int().min(-100).max(4000)),
    ),
  elevation_source: z.enum(['gsi-major', 'gsi-dem10b', '']),
  source_ref: z.string().regex(/^(?:gsi-major\/[1-9]\d*|gsi-natural\/15\/\d+\/\d+)$/),
});
const columns = Object.keys(mountain.shape);

function unique(values: string[], label: string) {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw Error(`Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

const key = (s: string) => normalizeAreaInput(s).replaceAll('ゖ', 'け');

function record(values: Record<string, string>, line: number) {
  const parsed = mountain.safeParse(values);
  if (!parsed.success) throw Error(`Invalid mountain row ${line}: ${parsed.error.message}`);
  const r = parsed.data;
  const prefs = r.prefecture_ids.map((id) => byId.get(id)!);
  const codes = prefs.map((p) => String(jis.indexOf(p.ja) + 1).padStart(2, '0'));
  const regions = [...new Set(prefs.map((p) => p.regionId))];
  if (codes.join('|') !== r.prefecture_codes || regions.join('|') !== r.region_ids)
    throw Error(`Inconsistent prefectures: ${r.mountain_id}`);
  if (r.point_type === 'summit') {
    if (!r.source_ref.startsWith('gsi-major/') || r.elevation_source !== 'gsi-major' || r.elevation_m === null)
      throw Error(`Invalid summit source: ${r.mountain_id}`);
  } else {
    const tile = project([r.longitude, r.latitude], 15).map(Math.floor).join('/');
    if (
      r.source_ref !== 'gsi-natural/15/' + tile ||
      r.elevation_source !== (r.elevation_m === null ? '' : 'gsi-dem10b')
    )
      throw Error(`Invalid representative source: ${r.mountain_id}`);
  }
  unique(r.prefecture_ids, 'prefecture');
  unique(r.areas.map(key), 'area');
  unique(r.readings.map(key), 'reading');
  unique([...new Set([r.name_ja, ...r.readings].map(key)), ...r.aliases.map(key)], 'alias');
  return {
    ...r,
    readings: r.readings.join('|'),
    aliases: r.aliases.join('|'),
    romaji: r.romaji.join('|'),
    prefecture_ids: r.prefecture_ids.join('|'),
    areas: r.areas.join('|'),
  };
}

function decode(bytes: Uint8Array) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
}

function records(bytes: Uint8Array, expected: string[]) {
  const [header, ...rows]: string[][] = parse(decode(bytes));
  if (!header || !rows.length) throw Error('Empty mountain dataset');
  unique(header, 'column');
  if (
    header.length !== expected.length ||
    header.some((name, i) => name !== expected[i]) ||
    columns.some((name) => !header.includes(name))
  )
    throw Error('Invalid mountain CSV columns');
  const indices = columns.map((name) => header.indexOf(name));
  const result = rows.map((row, i) =>
    record(Object.fromEntries(columns.map((name, j) => [name, row[indices[j]]])), i + 2),
  );
  unique(
    result.map((r) => r.mountain_id),
    'mountain ID',
  );
  unique(
    result.map((r) => `${r.longitude},${r.latitude}`),
    'coordinates',
  );
  unique(
    result.filter((r) => r.point_type === 'summit').map((r) => r.source_ref),
    'GSI number',
  );
  return result;
}

function verifyHash(file: string, bytes: Uint8Array | string, expected: string) {
  if (checksum(bytes) !== expected) throw Error(`SHA-256 mismatch for ${file}`);
}

export function validateMaster(root: string) {
  const bytes = readFileSync(join(root, 'master.csv'));
  verifyHash('master.csv', bytes, source(root).master_sha256);
  return records(bytes, columns);
}

async function download(url: string, limit: number) {
  const response = await fetch(url, { signal: AbortSignal.timeout(45000) });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw Error(`${url}: HTTP ${response.status}`);
  }
  return readBounded(response.body, limit, `Oversized asset: ${url}`);
}

export async function updateMaster(root: string, output: string) {
  const pin = source(root);
  const base = `${pin.repository}/releases/download/${pin.tag}/`;
  const meta = metadata.parse(JSON.parse(decode(await download(base + 'metadata.json', 1024 * 1024))));
  if (meta.version !== pin.tag || meta.schema_version !== pin.schema_version)
    throw Error('Unexpected MountainSet JP version or schema');
  const bytes = await download(base + 'mountains.csv', 8 * 1024 * 1024);
  verifyHash('mountains.csv', bytes, pin.sha256);
  const rows = records(bytes, meta.csv.columns);
  const summits = rows.filter((r) => r.point_type === 'summit').length;
  if (
    rows.length !== meta.points ||
    summits !== meta.summits ||
    rows.length - summits !== meta.representatives ||
    rows.filter((r) => r.elevation_m === null).length !== meta.missing_elevations
  )
    throw Error('Inconsistent MountainSet JP counts');
  const master = csv(
    rows.sort((a, b) => a.mountain_id.localeCompare(b.mountain_id)),
    columns,
  );
  if (resolve(output) === resolve(root)) verifyHash('master.csv', master, pin.master_sha256);

  await mkdir(output, { recursive: true });
  const path = join(output, 'master.csv');
  const partial = path + '.' + process.pid + '.partial';
  try {
    await writeFile(partial, master);
    await rename(partial, path);
  } finally {
    await rm(partial, { force: true });
  }
  console.log(`${path} SHA-256: ${checksum(master)}`);
  return rows;
}
