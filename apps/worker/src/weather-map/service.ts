import { HOUR } from '@powdercrawl/snow-data/jma/source';
import * as z from 'zod';
import type { Env } from '../env';
import { forecastLicenseUrl, type Locale, localPath, translator, weatherMapPath } from '../web/model';
import { analysisIndex, analysisSource } from './analysis';
import { mapModel, utcHour, type WeatherMapIndex, weatherMapIndex } from './schema';

export const weatherMapPrefix = 'weather-map/v1/';
export const reliefOrigin = 'https://cyberjapandata.gsi.go.jp';
export const forecastSource = 'https://open-meteo.com/';
const temperature = z.literal([850, 700]);
const layer = z.enum(['snow', 'precipitation']);

export const weatherMapInput = z.strictObject({
  model: mapModel.optional().describe('Forecast model. Default ICON. MSM has no snowfall forecast layer.'),
  layer: layer
    .optional()
    .describe(
      'Forecast water equivalent of snowfall (default) or total precipitation, in mm. MSM always uses total precipitation.',
    ),
  wind: z.boolean().optional().describe('Show wind at 10 m (default true).'),
  temperature: temperature.optional().describe('Optional pressure level in hPa for air temperature.'),
  latitude: z.number().min(20).max(46).optional(),
  longitude: z.number().min(122).max(154).optional(),
  time: utcHour
    .optional()
    .describe('Initial valid hour in UTC, e.g. 2027-01-01T01:00:00Z. Defaults to latest analysis.'),
});

export const weatherMapSchema = weatherMapInput.extend({
  lang: z.enum(['ja', 'en']),
  model: mapModel,
  layer,
  wind: z.boolean(),
  temperature: temperature.nullable(),
  time: utcHour,
  retrievedAt: z.iso
    .datetime({ precision: 0 })
    .describe('Check retrieval to identify which file this timestamp describes.'),
  retrieval: z
    .enum(['analysis_index', 'forecast_grid', 'grid_index'])
    .describe(
      'JMA publication list, selected forecast surface grid, or forecast inventory. An inventory check does not date the individual grids.',
    ),
  analysisTimes: z.array(utcHour).describe('Published JMA 3-hour snowfall analyses in cm, oldest first.'),
  forecastTimes: z.array(utcHour).describe('Available surface forecast hours for the selected model, oldest first.'),
  run: utcHour.nullable().describe('Initialization time of the selected forecast model in UTC.'),
  source: z.object({ analysis: z.url(), forecast: z.url(), license: z.url() }),
  warnings: z.array(z.string()),
  url: z.url(),
});

export type WeatherMap = z.infer<typeof weatherMapSchema>;
type Selection = z.infer<typeof weatherMapInput>;

export class WeatherMapError extends Error {
  constructor(
    public readonly status: 400 | 503,
    message: string,
  ) {
    super(message);
  }
}

function invalid(lang: Locale) {
  return new WeatherMapError(
    400,
    translator(lang)(
      '地図の指定を確認してください。緯度と経度は両方を、時刻は UTC の正時を指定してください。',
      'Check the map selection. Supply both coordinates or neither and use a whole hour in UTC.',
    ),
  );
}

export function weatherMapQuery(query: URLSearchParams, lang: Locale): Selection {
  const values: Record<string, unknown> = {};
  for (const [name, value] of query) {
    if (!Object.hasOwn(weatherMapInput.shape, name) || Object.hasOwn(values, name)) throw invalid(lang);
    if (name === 'latitude' || name === 'longitude' || name === 'temperature') {
      if (!/^\d+(?:\.\d+)?$/.test(value)) throw invalid(lang);
      values[name] = Number(value);
    } else if (name === 'wind' && (value === 'true' || value === 'false')) values[name] = value === 'true';
    else values[name] = value;
  }
  const parsed = weatherMapInput.safeParse(values);
  if (!parsed.success) throw invalid(lang);
  return parsed.data;
}

async function readGrids(env: Env) {
  if (env.RAW_WRITES_ENABLED === 'false') return;
  const file = await env.RAW.get(weatherMapPrefix + 'index.json');
  return file && weatherMapIndex.parse(await file.json());
}

export async function weatherManifest(
  env: Env,
  origin: string,
  waitUntil: ExecutionContext['waitUntil'],
  cacheOnly = false,
) {
  // A delayed or missing update at either source must not remove the other source's data.
  const [jma, grids] = await Promise.all([
    analysisIndex(origin, waitUntil, cacheOnly).catch(() => undefined),
    readGrids(env).catch(() => undefined),
  ]);
  const analysis = jma?.analysis ?? [];
  const cutoff = analysis.length ? Date.parse(analysis[analysis.length - 1]) : Math.floor(Date.now() / HOUR) * HOUR;
  // A failed publication leaves the last index intact. Never replay an old forecast as an analysis.
  const frames =
    grids?.frames.filter(({ time, run, model }) => {
      const offset = (Date.parse(time) - cutoff) / HOUR;
      if (offset <= 0) return model === 'msm' && run === time && offset >= -24;
      return offset <= 48 && run < time;
    }) ?? [];
  if (!analysis.length && !frames.some((frame) => frame.run < frame.time)) return;
  const retrievedAt = frames.length ? grids?.retrievedAt : jma?.retrievedAt;
  if (!retrievedAt) return;
  return { retrievedAt, analysisRetrievedAt: jma?.retrievedAt, analysis, frames };
}

function forecastHours(frames: WeatherMapIndex['frames'], model: WeatherMap['model']) {
  const available = frames.filter(
    (frame) => frame.model === model && frame.grid === 'surface' && frame.run < frame.time,
  );
  const run =
    available
      .map((frame) => frame.run)
      .sort()
      .at(-1) ?? null;
  return {
    run,
    forecastTimes: available
      .filter((frame) => frame.run === run)
      .map((frame) => frame.time)
      .sort(),
  };
}

export async function selectWeatherMap(
  env: Env,
  origin: string,
  lang: Locale,
  input: Selection,
  waitUntil: ExecutionContext['waitUntil'],
  cacheOnly = false,
): Promise<WeatherMap> {
  const t = translator(lang);
  const { latitude, longitude, model = 'icon', wind = true, temperature = null } = input;
  const layer = model === 'msm' ? 'precipitation' : (input.layer ?? 'snow');
  if ((latitude === undefined) !== (longitude === undefined)) throw invalid(lang);
  const manifest = await weatherManifest(env, origin, waitUntil, cacheOnly);
  if (!manifest)
    throw new WeatherMapError(503, t('気象マップのデータを取得できません。', 'Weather map data is unavailable.'));
  const { analysis: analysisTimes, frames } = manifest;
  const last = analysisTimes.at(-1);
  const cutoff = last ? Date.parse(last) : Math.floor(Date.now() / HOUR) * HOUR;
  const { run, forecastTimes } = forecastHours(frames, model);
  const time = input.time ?? last ?? forecastTimes[0] ?? new Date(cutoff).toISOString().replace('.000Z', 'Z');
  const warnings = [];
  if (!last) warnings.push(t('気象庁の解析降雪量を取得できません。', 'JMA snowfall analyses are unavailable.'));
  if (!run) warnings.push(t('選択したモデルの予報はありません。', 'Forecasts for the selected model are unavailable.'));
  if (model === 'msm')
    warnings.push(
      t(
        'MSM は降雪水量を提供していないため、降水量を表示します。',
        'MSM provides total precipitation without a separate snowfall field.',
      ),
    );
  const selected = frames.find(
    (frame) => frame.model === model && frame.grid === 'surface' && frame.run === run && frame.time === time,
  );
  const analysisAt = analysisTimes.includes(time) ? manifest.analysisRetrievedAt : undefined;
  if (!analysisAt && !selected) {
    warnings.push(t('指定した時刻のデータはありません。', 'The requested hour is unavailable.'));
  }
  const url = new URL(localPath(weatherMapPath, lang), origin);
  const selection = { model, layer, wind, temperature, latitude, longitude, time };
  for (const [key, value] of Object.entries(selection)) {
    if (value != null) url.searchParams.set(key, String(value));
  }
  return {
    ...selection,
    lang,
    retrievedAt: analysisAt ?? selected?.retrievedAt ?? manifest.retrievedAt,
    retrieval: analysisAt
      ? 'analysis_index'
      : selected?.retrievedAt
        ? 'forecast_grid'
        : frames.length
          ? 'grid_index'
          : 'analysis_index',
    analysisTimes,
    forecastTimes,
    run,
    warnings,
    source: { analysis: analysisSource, forecast: forecastSource, license: forecastLicenseUrl },
    url: url.href,
  };
}
