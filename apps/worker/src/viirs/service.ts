import * as z from 'zod';
import type { Env } from '../env';
import { type Locale, localPath, snowCoverPath, translator } from '../web/model';

export const viirsPrefix = 'viirs/v1/';
export const snowCoverDoi = 'https://doi.org/10.5067/2YJ7GZPW2NNB';
const source =
  'Riggs, G. A. and D. K. Hall (2021). VIIRS/JPSS1 CGF Snow Cover Daily L3 Global 375m SIN Grid, Version 2. NOAA-20 VJ110A1F, Japan subset. NASA NSIDC DAAC.';

export const snowCoverInput = z.strictObject({
  latitude: z.number().min(20).max(46).optional(),
  longitude: z.number().min(122).max(154).optional(),
  date: z.iso.date().optional(),
});

export const snowCoverSchema = z.object({
  lang: z.enum(['ja', 'en']),
  date: z.iso.date().describe('UTC product date. A cloud-gap-filled pixel can be older.'),
  dates: z.array(z.iso.date()),
  retrievedAt: z.iso.datetime(),
  source: z.string(),
  doi: z.url(),
  url: z.url(),
  point: z
    .object({
      latitude: z.number(),
      longitude: z.number(),
      snow: z.boolean().nullable().describe('Null means no snow determination is available.'),
      ndsi: z.int().min(0).max(100).nullable().describe('Scaled CGF NDSI, not a percentage or depth.'),
      code: z
        .int()
        .min(0)
        .max(255)
        .nullable()
        .describe('Original CGF_NDSI_Snow_Cover byte, null outside published granules.'),
      cloudPersistenceDays: z.int().min(0).max(254).nullable(),
      observedDate: z.iso.date().nullable().describe('UTC date of the contributing observation, if known.'),
      granule: z.string().nullable(),
    })
    .optional(),
});

export type SnowCover = z.infer<typeof snowCoverSchema>;
type Selection = z.infer<typeof snowCoverInput>;

const indexSchema = z.object({
  days: z
    .array(
      z.object({
        date: z.iso.date(),
        retrievedAt: z.iso.datetime(),
        tiles: z.record(z.string(), z.string()),
      }),
    )
    .nonempty(),
});

export class SnowCoverError extends Error {
  constructor(
    public readonly status: 400 | 404 | 503,
    message: string,
  ) {
    super(message);
  }
}

function invalid(lang: Locale) {
  return new SnowCoverError(
    400,
    translator(lang)(
      '緯度（20〜46）と経度（122〜154）は両方を指定してください。対象日は YYYY-MM-DD 形式です。',
      'Supply both latitude (20–46) and longitude (122–154) or neither. Use YYYY-MM-DD for the product date.',
    ),
  );
}

export function snowCoverQuery(params: URLSearchParams, lang: Locale) {
  const input: Selection = {};
  for (const [key, value] of params) {
    if (key.startsWith('utm_')) continue;
    if (params.getAll(key).length !== 1) throw invalid(lang);
    if (key === 'latitude' || key === 'longitude') {
      if (!/^\d+(?:\.\d+)?$/.test(value)) throw invalid(lang);
      input[key] = Number(value);
    } else if (key === 'date') input.date = value;
    else if (key !== 'lang' || value !== lang) throw invalid(lang);
  }
  return input;
}

// Use HDF-EOS StructMetadata.0 grid edges in metres. Replacing the published
// extent with πR can move points on decimal latitude boundaries by one row.
export function nativeCell(latitude: number, longitude: number) {
  const radius = 6371007.181;
  const north = 10007554.677;
  const pixel = north / (9 * 3000);
  const phi = (latitude * Math.PI) / 180;
  const x = Math.floor((north * 2 + ((radius * longitude * Math.PI) / 180) * Math.cos(phi)) / pixel);
  const y = Math.floor((north - radius * phi) / pixel);
  return {
    tile: 'h' + Math.floor(x / 3000) + 'v0' + Math.floor(y / 3000),
    offset: ((y % 3000) * 3000 + (x % 3000)) * 2,
  };
}

export async function readDays(env: Env, lang: Locale) {
  if (env.RAW_WRITES_ENABLED === 'false') throw unavailable(lang);
  try {
    const index = await env.RAW.get(viirsPrefix + 'index.json');
    return indexSchema.parse(await index?.json()).days;
  } catch {
    throw unavailable(lang);
  }
}

function unavailable(lang: Locale) {
  return new SnowCoverError(
    503,
    translator(lang)(
      '衛星積雪域データを取得できませんでした。しばらくしてからお試しください。',
      'Satellite snow cover is unavailable. Please try again later.',
    ),
  );
}

async function readCell(env: Env, key: string, offset: number, lang: Locale) {
  try {
    const object = await env.RAW.get(key, { range: { offset, length: 2 } });
    const bytes = object && new Uint8Array(await object.arrayBuffer());
    if (bytes?.length === 2) return bytes;
  } catch {
    // A storage error must not be reported as an observation of snow-free ground.
  }
  throw unavailable(lang);
}

export async function snowCover(env: Env, origin: string, lang: Locale, input: Selection): Promise<SnowCover> {
  const { latitude, longitude, date } = input;
  if (!snowCoverInput.safeParse(input).success || (latitude === undefined) !== (longitude === undefined)) {
    throw invalid(lang);
  }
  const days = await readDays(env, lang);
  const day = date ? days.find((item) => item.date === date) : days[0];
  if (!day)
    throw new SnowCoverError(
      404,
      translator(lang)('指定した対象日のデータはありません。', 'No data is available for that product date.'),
    );

  const url = new URL(localPath(snowCoverPath, lang), origin);
  url.searchParams.set('date', day.date);
  let point: SnowCover['point'];
  if (latitude !== undefined && longitude !== undefined) {
    url.searchParams.set('latitude', String(latitude));
    url.searchParams.set('longitude', String(longitude));
    const { tile, offset } = nativeCell(latitude, longitude);
    const granule = day.tiles[tile] ?? null;
    const [code, persistence] = granule
      ? await readCell(env, viirsPrefix + day.date + '/' + tile + '.bin', offset, lang)
      : [null, null];
    const ndsi = code !== null && code <= 100 ? code : null;
    const cloudPersistenceDays = ndsi === null || persistence === 255 ? null : persistence;
    const observedDate =
      cloudPersistenceDays === null
        ? null
        : new Date(Date.parse(day.date) - cloudPersistenceDays * 86400000).toISOString().slice(0, 10);
    point = {
      latitude,
      longitude,
      snow: ndsi === null ? null : ndsi > 0,
      ndsi,
      code,
      cloudPersistenceDays,
      observedDate,
      granule,
    };
  }
  return {
    lang,
    date: day.date,
    dates: days.map((item) => item.date),
    retrievedAt: day.retrievedAt,
    source,
    doi: snowCoverDoi,
    url: url.href,
    ...(point && { point }),
  };
}
