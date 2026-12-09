import { hourlySnowfallSourceUrl } from '../jma/hourly-snowfall.ts';
import { HOUR, JST, jstDayStart, sourceUrl } from '../jma/source.ts';
import { noWeatherCodes, weatherLabel } from '../jma/weather-codes.ts';
import type { Language } from '../stations/regions.ts';
import { type Station, stamp } from './readings.ts';

export interface WeatherReading<T = number, U = T extends number ? '°C' | 'm/s' : 'compass'> {
  value: T | null;
  unit: U;
  quality: number | null;
  state: 'observed' | 'missing' | 'not_observed';
}

export interface PresentWeatherReading extends WeatherReading<number, 'code'> {
  label: string | null;
}

export interface WeatherBlock {
  observedAt: string | null;
  fetchedAt: string | null;
  publishedAt: string | null;
  sourceUrl: string | null;
  qualitySystem: 'amedas_aqc';
  temperature?: WeatherReading;
  windSpeed?: WeatherReading;
  windDirection?: WeatherReading<string>;
  relativeHumidity?: WeatherReading<number, '%'>;
  sunshineDuration?: WeatherReading<number, 'h'>;
  presentWeather?: PresentWeatherReading;
  visibility?: WeatherReading<number, 'm'>;
}

export interface ExtremeReading extends WeatherReading {
  sourceUrl: string | null;
  occurredAt: string | null;
  timeQuality: number | null;
  direction?: string | null;
  directionQuality?: number | null;
}

export interface DayExtremes {
  reportingDate: string | null;
  asOf: string | null;
  qualitySystem: 'jma_csv';
  temperatureMax?: ExtremeReading;
  temperatureMin?: ExtremeReading;
  windMax?: ExtremeReading;
  gustMax?: ExtremeReading;
}

export interface WeatherRow {
  observed_at: number | null;
  cells: string | null;
  fetched_at: number | null;
  published_at: number | null;
}

export const latestWeatherHour =
  '(SELECT max(observed_at) FROM hourly_weather WHERE observed_at > ?1 AND observed_at <= ?2)';
// Snow-station extrema have been in extras since before nationwide weather collection.
export const snowExtremeCells = "json_remove(o.extras,'$.preall','$.mxsnc','$.sndall')";

const directions = [
  'calm',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
  'N',
];
const csvDirections = [
  '静穏',
  '北北東',
  '北東',
  '東北東',
  '東',
  '東南東',
  '南東',
  '南南東',
  '南',
  '南南西',
  '南西',
  '西南西',
  '西',
  '西北西',
  '北西',
  '北北西',
  '北',
];

function aqcReading<T, U extends string>(value: T | null, quality: number | null, unit: U): WeatherReading<T, U> {
  const observed = value !== null && (quality === 0 || quality === 1 || quality === 4);
  return {
    value: observed ? value : null,
    quality,
    unit,
    state: observed ? 'observed' : quality === 7 ? 'not_observed' : 'missing',
  };
}

export function hourlyWeather(
  station: Station,
  lang: Language,
  row?: WeatherRow,
  hour = row?.observed_at ?? null,
): WeatherBlock | undefined {
  const temperature = station.elements.includes('temperature');
  const wind = station.elements.includes('wind');
  if (!temperature && !wind) return undefined;
  // Cells follow weatherKeys in the AMeDAS map parser.
  const [temp, tq, direction, dq, speed, sq, humidity, hq, sunshine, sunq, code, cq, visibility, vq]: (
    | number
    | null
    | undefined
  )[] = JSON.parse(row?.cells ?? '[]');
  // Humidity, sunshine, present weather and visibility appear only where the map reports them for this hour.
  const reported = (value: number | null | undefined, quality: number | null | undefined) =>
    value != null || quality != null;
  const presentWeather = (): PresentWeatherReading => {
    const reading = aqcReading(
      code == null || (noWeatherCodes as readonly number[]).includes(code) ? null : code,
      cq ?? null,
      'code',
    );
    return { ...reading, label: reading.value === null ? null : weatherLabel(reading.value, lang) };
  };
  return {
    observedAt: stamp(hour),
    fetchedAt: stamp(row?.fetched_at),
    publishedAt: stamp(row?.published_at),
    sourceUrl: row?.cells && hour !== null ? hourlySnowfallSourceUrl(hour) : null,
    qualitySystem: 'amedas_aqc',
    ...(temperature && { temperature: aqcReading(temp ?? null, tq ?? null, '°C') }),
    ...(wind && {
      windSpeed: aqcReading(speed ?? null, sq ?? null, 'm/s'),
      windDirection: aqcReading(direction == null ? null : (directions[direction] ?? null), dq ?? null, 'compass'),
    }),
    ...(reported(humidity, hq) && { relativeHumidity: aqcReading(humidity ?? null, hq ?? null, '%') }),
    ...(reported(sunshine, sunq) && { sunshineDuration: aqcReading(sunshine ?? null, sunq ?? null, 'h') }),
    ...(reported(code, cq) && { presentWeather: presentWeather() }),
    ...(reported(visibility, vq) && { visibility: aqcReading(visibility ?? null, vq ?? null, 'm') }),
  };
}

type ExtremeKind = 'mxtemsadext' | 'mntemsadext' | 'mxwsp' | 'gust';
type Cells = (string | number | null)[];
const validCsv = (quality: unknown) => quality === 8 || quality === 5 || quality === 4;

export function dayExtremes(
  station: Station,
  json: string | null | undefined,
  hour: number | null,
): DayExtremes | undefined {
  const temperature = station.elements.includes('temperature');
  const wind = station.elements.includes('wind');
  if (!temperature && !wind) return undefined;
  const cells: Partial<Record<ExtremeKind, Cells | null>> = JSON.parse(json ?? '{}');
  // The midnight CSV closes the preceding JST reporting day. Its 24:00 is also a valid occurrence time.
  const start = hour === null ? null : jstDayStart(hour - 1);
  function extreme(kind: ExtremeKind): ExtremeReading {
    const data = cells[kind];
    const isWind = kind === 'mxwsp' || kind === 'gust';
    const timeIndex = isWind ? 4 : 2;
    const q = data?.[1];
    const quality = typeof q === 'number' ? q : null;
    const h = data?.[timeIndex],
      m = data?.[timeIndex + 1],
      qt = data?.[timeIndex + 2];
    const timeValid =
      start !== null &&
      typeof h === 'number' &&
      typeof m === 'number' &&
      Number.isInteger(h) &&
      Number.isInteger(m) &&
      h >= 0 &&
      h <= 24 &&
      m >= 0 &&
      m < 60 &&
      (h < 24 || m === 0) &&
      validCsv(qt);
    const value = validCsv(quality) && typeof data?.[0] === 'number' ? data[0] : null;
    const result: ExtremeReading = {
      value,
      quality,
      unit: isWind ? 'm/s' : '°C',
      state: value !== null ? 'observed' : quality === 0 ? 'not_observed' : 'missing',
      sourceUrl: data && hour !== null ? sourceUrl(kind, hour) : null,
      occurredAt: timeValid ? stamp(start + h * HOUR + m * 60_000) : null,
      timeQuality: typeof qt === 'number' ? qt : null,
    };
    if (isWind) {
      const label = data?.[2];
      result.directionQuality = typeof data?.[3] === 'number' ? data[3] : null;
      result.direction =
        validCsv(result.directionQuality) && typeof label === 'string'
          ? label === '風向不定'
            ? 'variable'
            : (directions[csvDirections.indexOf(label)] ?? null)
          : null;
    }
    return result;
  }
  return {
    reportingDate: start === null ? null : new Date(start + JST).toISOString().slice(0, 10),
    asOf: stamp(hour),
    qualitySystem: 'jma_csv',
    ...(temperature && { temperatureMax: extreme('mxtemsadext'), temperatureMin: extreme('mntemsadext') }),
    ...(wind && { windMax: extreme('mxwsp'), gustMax: extreme('gust') }),
  };
}
