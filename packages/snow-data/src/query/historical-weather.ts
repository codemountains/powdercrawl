import type { ObsdlHour, ObsdlReading } from '../jma/obsdl.ts';
import { DAY, HOUR, jstDayStart } from '../jma/source.ts';
import { obsdlWeatherLabel } from '../jma/weather-codes.ts';
import type { Language } from '../stations/regions.ts';
import { jstDate } from './daily.ts';
import { stamp } from './readings.ts';

export const historicalWeatherSourceUrl = 'https://www.data.jma.go.jp/risk/obsdl/';
export const historicalWeatherDaysSql = `SELECT day,readings FROM obsdl_station_days
  WHERE station_id=?1 AND day BETWEEN ?2 AND ?3 ORDER BY day`;

export interface HistoricalWeatherDay {
  day: number;
  readings: string;
}

export interface HistoricalWeatherReading {
  value: number | null;
  observedAt: string | null;
  quality: number | null;
  state: 'observed' | 'missing' | 'not_observed' | 'pending' | 'not_collected';
  unit: 'code' | '%' | 'h';
  homogeneity: number | null;
  noPhenomenon?: 0 | 1 | null;
}

export interface HistoricalWeather {
  sourceUrl: string;
  qualitySystem: 'jma_csv';
  weather: HistoricalWeatherReading & { label: string | null };
  relativeHumidity: HistoricalWeatherReading;
  sunshineDuration: HistoricalWeatherReading;
}

export interface LatestHistoricalWeather extends HistoricalWeather {
  latestCollectedReportingDate: string | null;
}

// A CSV reporting day runs from 01:00 through midnight at the start of the next JST date.
export function historicalWeatherDayRange(startHour: number, endHour: number) {
  return [jstDayStart(startHour - 1), jstDayStart(endHour - 1)] as const;
}

// The scheduled run and its retry collect a reporting day by 05:50 JST on the next date.
// The Grafana freshness alert uses the same deadline.
export function historicalWeatherDue(hour: number) {
  return jstDayStart(hour - 1) + DAY + 5 * HOUR + 50 * 60_000;
}

export function historicalWeatherHours(rows: HistoricalWeatherDay[], startHour: number, endHour: number) {
  const hours = new Map<number, ObsdlHour>();
  for (const row of rows) {
    const readings: ObsdlHour[] = JSON.parse(row.readings);
    for (const [index, cells] of readings.entries()) {
      const hour = row.day + (index + 1) * HOUR;
      if (hour >= startHour && hour <= endHour) hours.set(hour, cells);
    }
  }
  return hours;
}

function reading(
  cell: ObsdlReading | undefined,
  hour: number | null,
  unit: HistoricalWeatherReading['unit'],
  now?: number,
): HistoricalWeatherReading {
  const value = cell?.value ?? null;
  const quality = cell?.quality ?? null;
  const uncollected =
    hour !== null && now !== undefined && now < historicalWeatherDue(hour) ? 'pending' : 'not_collected';
  const state = !cell ? uncollected : value !== null ? 'observed' : quality === 0 ? 'not_observed' : 'missing';
  return {
    value,
    observedAt: value === null ? null : stamp(hour),
    quality,
    state,
    unit,
    homogeneity: cell?.homogeneity ?? null,
    ...(cell?.noPhenomenon !== undefined && { noPhenomenon: cell.noPhenomenon }),
  };
}

function historicalWeather(
  lookup: (key: keyof ObsdlHour, unit: HistoricalWeatherReading['unit']) => HistoricalWeatherReading,
  lang: Language,
): HistoricalWeather {
  const weather = lookup('weather', 'code');
  return {
    qualitySystem: 'jma_csv',
    sourceUrl: historicalWeatherSourceUrl,
    weather: { ...weather, label: weather.value === null ? null : obsdlWeatherLabel(weather.value, lang) },
    relativeHumidity: lookup('relativeHumidity', '%'),
    sunshineDuration: lookup('sunshineDuration', 'h'),
  };
}

export function historicalWeatherAt(
  cells: ObsdlHour | undefined,
  hour: number,
  lang: Language,
  now: number,
): HistoricalWeather {
  return historicalWeather((key, unit) => reading(cells?.[key], hour, unit, now), lang);
}

export function latestHistoricalWeather(
  days: HistoricalWeatherDay[],
  startHour: number,
  endHour: number,
  lang: Language,
): LatestHistoricalWeather {
  // The station-day query and the readings inside each day are both in time order.
  const latestDay = days.at(-1);
  const samples = Array.from(historicalWeatherHours(days, startHour, endHour));
  return {
    latestCollectedReportingDate: latestDay ? jstDate(latestDay.day) : null,
    ...historicalWeather((key, unit) => {
      const last = samples.findLast(([, cells]) => cells[key].value !== null) ?? samples.at(-1);
      return reading(last?.[1][key], last?.[0] ?? null, unit);
    }, lang),
  };
}
