import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import * as z from 'zod';
import type { Bounds } from './gsi.ts';

const resortId = z.string().regex(/^ski-\d{6,}$/);
const areaId = z
  .string()
  .regex(/^area-\d{6,}$/)
  .or(z.literal(''));
const liftId = z.string().regex(/^lift-\d{6,}$/);
const text = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^=+@-]/);
const lon = z.number().min(120).max(155);
const lat = z.number().min(20).max(46);
const meters = z.number().int().min(-100).max(4000);
const numeric = (type: z.ZodNumber) =>
  z
    .string()
    .regex(/^-?\d+(\.\d+)?$/)
    .transform(Number)
    .pipe(type);
const optionalHeight = z
  .literal('')
  .transform(() => null)
  .or(numeric(meters));
const end = z.enum(['upper', 'base']);
const source = z.strictObject({ source_id: text, url: z.url({ protocol: /^https?$/ }), verified_at: z.iso.date() });
const resort = z.strictObject({
  resort_id: resortId,
  name_ja: text,
  name_en: text.or(z.literal('')),
  prefecture_code: z.string().regex(/^(0[1-9]|[1-3]\d|4[0-7])$/),
  municipality_code: z.string().regex(/^\d{5}$/),
  source_id: text,
  status: z.enum(['active', 'unverified', 'suspended', 'retired']),
  west: numeric(lon),
  south: numeric(lat),
  east: numeric(lon),
  north: numeric(lat),
  upper_m: optionalHeight,
  base_m: optionalHeight,
  selection: z.enum(['pending', 'automatic', 'manual']),
});
const scope = { resort_id: resortId, area_id: areaId };
const area = z.strictObject({ area_id: areaId.refine(Boolean), resort_id: resortId, name_ja: text, source_id: text });
const link = z.strictObject({
  ...scope,
  lift_id: liftId,
  role: z.enum(['ski', 'connection', 'access', 'sightseeing', 'other', 'unknown']),
  source_id: text,
});
const override = z.strictObject({
  ...scope,
  end,
  mode: z.enum(['fixed', 'lift']),
  lift_id: liftId.or(z.literal('')),
  longitude: numeric(lon),
  latitude: numeric(lat),
  elevation_m: optionalHeight,
  reason: text,
  source_id: text,
});
export const point = z.strictObject({
  point_id: text,
  ...scope,
  name_ja: text,
  end,
  longitude: numeric(lon),
  latitude: numeric(lat),
  elevation_m: numeric(meters),
  lift_id: liftId.or(z.literal('')),
  source_id: text,
  verified_at: z.iso.date(),
});
const lift = z.strictObject({
  type: z.literal('Feature'),
  id: liftId,
  geometry: z.strictObject({ type: z.literal('LineString'), coordinates: z.array(z.tuple([lon, lat])).min(2) }),
  properties: z.strictObject({
    status: z.enum(['active', 'missing', 'review_required', 'retired']),
    start_m: meters,
    end_m: meters,
    version: text,
    successors: z.array(liftId),
    name_ja: text.or(z.literal('')),
  }),
});
export type Lift = z.infer<typeof lift>;
export type Resort = z.infer<typeof resort>;
export type Point = z.infer<typeof point>;
export const bounds = (r: Resort): Bounds => [r.west, r.south, r.east, r.north];
export const pointId = (id: string, side: Point['end']) => `point-${id}-${side}`;
export const geojson = (features: Lift[]) => JSON.stringify({ type: 'FeatureCollection', features }, null, 2) + '\n';
export const csv = (rows: object[], columns: string[]) => stringify(rows, { header: true, columns });

function table<T extends z.ZodRawShape>(path: string, schema: z.ZodObject<T>) {
  const [header, ...values]: string[][] = parse(readFileSync(path), { bom: true, skip_empty_lines: true });
  const keys = Object.keys(schema.shape);
  if (header?.length !== keys.length || header.some((key, i) => key !== keys[i]))
    throw Error(`Invalid columns in ${path}`);
  return values.map((values, index) => {
    const row = schema.safeParse(Object.fromEntries(header.map((k, i) => [k, values[i]])));
    if (!row.success) throw Error(`${path}:${index + 2} ${row.error.message}`);
    return row.data;
  });
}

export function readCatalog(root: string) {
  const data = {
    sources: table(join(root, 'sources.csv'), source),
    resorts: table(join(root, 'resorts.csv'), resort),
    areas: table(join(root, 'areas.csv'), area),
    links: table(join(root, 'resort-lifts.csv'), link),
    overrides: table(join(root, 'overrides.csv'), override),
    lifts: z
      .strictObject({ type: z.literal('FeatureCollection'), features: z.array(lift) })
      .parse(JSON.parse(readFileSync(join(root, 'lifts.geojson'), 'utf8'))).features,
    published: table(join(root, 'published/ski-resorts.csv'), point),
  };
  validateCatalog(data);
  return data;
}
export type Catalog = ReturnType<typeof readCatalog>;

function unique(ids: string[]) {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw Error(`Duplicate key: ${id}`);
    seen.add(id);
  }
  return seen;
}

export function validateCatalog(data: Catalog) {
  const sources = unique(data.sources.map((s) => s.source_id));
  const resorts = unique(data.resorts.map((r) => r.resort_id));
  unique(data.areas.map((a) => a.area_id));
  const lifts = unique(data.lifts.map((l) => l.id));
  unique(data.links.map((l) => [l.resort_id, l.area_id, l.lift_id].join('/')));
  unique(data.overrides.map((o) => [o.resort_id, o.area_id, o.end].join('/')));
  unique(data.published.map((p) => p.point_id));
  for (const r of data.resorts) {
    if (
      !r.municipality_code.startsWith(r.prefecture_code) ||
      r.west >= r.east ||
      r.south >= r.north ||
      r.east - r.west > 1 ||
      r.north - r.south > 1
    )
      throw Error(`Invalid municipality or search window: ${r.resort_id}`);
    if (r.upper_m !== null && r.base_m !== null && r.upper_m <= r.base_m)
      throw Error(`Inverted reference heights: ${r.resort_id}`);
  }
  for (const l of data.lifts) {
    const { successors, status, start_m, end_m } = l.properties;
    if (successors.some((id) => !lifts.has(id) || id === l.id) || (successors.length && status !== 'retired'))
      throw Error(`Invalid successor: ${l.id}`);
    const coords = l.geometry.coordinates;
    if (start_m === end_m || coords[0].every((v, i) => v === coords.at(-1)![i]))
      throw Error(`Indeterminate endpoint order: ${l.id}`);
  }
  for (const row of [...data.resorts, ...data.areas, ...data.links, ...data.overrides, ...data.published]) {
    if (!sources.has(row.source_id) || !resorts.has(row.resort_id))
      throw Error(`Unknown source or resort: ${row.source_id}/${row.resort_id}`);
    if (
      'area_id' in row &&
      row.area_id &&
      !data.areas.some((a) => a.area_id === row.area_id && a.resort_id === row.resort_id)
    )
      throw Error(`Unknown area: ${row.area_id}`);
    if ('lift_id' in row && row.lift_id && !lifts.has(row.lift_id)) throw Error(`Unknown lift: ${row.lift_id}`);
  }
  for (const o of data.overrides) {
    if ((o.mode === 'lift') !== Boolean(o.lift_id)) throw Error(`Invalid override mode: ${o.resort_id}`);
  }
  for (const row of [...data.overrides, ...data.published]) {
    if (
      row.lift_id &&
      !data.links.some(
        (l) =>
          l.resort_id === row.resort_id &&
          (!row.area_id || l.area_id === row.area_id) &&
          l.role === 'ski' &&
          l.lift_id === row.lift_id,
      )
    )
      throw Error(`Not a ski lift in this scope: ${row.lift_id}`);
  }
  for (const p of data.published) {
    const id = p.area_id || p.resort_id;
    const owner = data.resorts.find((r) => r.resort_id === p.resort_id)!;
    if (owner.selection === 'pending' || owner.status === 'unverified') throw Error(`Unverified resort: ${id}`);
    if (
      !p.lift_id &&
      !data.overrides.some(
        (o) => o.mode === 'fixed' && o.resort_id === p.resort_id && o.area_id === p.area_id && o.end === p.end,
      )
    )
      throw Error(`Missing fixed-point evidence: ${id}`);
    if (p.point_id !== pointId(id, p.end)) throw Error(`Bad point ID: ${p.point_id}`);
    const other = data.published.find((q) => q.point_id === pointId(id, p.end === 'base' ? 'upper' : 'base'));
    if (!other || (p.end === 'upper' && p.elevation_m <= other.elevation_m)) throw Error(`Invalid pair: ${id}`);
    if (p.longitude === other.longitude && p.latitude === other.latitude) throw Error(`Coincident endpoints: ${id}`);
    if (p.area_id && !data.published.some((q) => q.resort_id === p.resort_id && !q.area_id))
      throw Error(`Missing resort pair: ${id}`);
  }
}
