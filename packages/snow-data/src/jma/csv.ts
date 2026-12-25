import type { JmaIssue } from './issues.ts';
import { snowfallHours, snowfallOffset } from './snowfall-periods.ts';
import { DAY, type DailyCsvKind, JST, type Kind } from './source.ts';

type Cell = string | number | null;
export type FileRows = Map<string, Cell[]>;
export type ParsedFile = { kind: Kind; rows: FileRows | null; fetchedAt: number };
export type MetricState = 'observed' | 'missing' | 'out_of_season' | 'not_observed' | 'no_phenomenon';

interface SnowMeasurement {
  value: number | null;
  quality: number | null;
  state: MetricState;
}

interface NormalizedObservation {
  stationId: string;
  snowDepth: SnowMeasurement;
  snowfall24h: SnowMeasurement;
  extras: Partial<Record<Exclude<Kind, 'snc'>, Cell[] | null>>;
}

function pair(index: number, label: string, unit: string) {
  return [
    { index, label: label + unit },
    { index: index + 1, label: label + 'の品質情報' },
  ];
}
function extreme(label: string, unit: string, wind = false) {
  const time = wind ? 13 : 11;
  return [
    ...pair(9, label, unit),
    ...(wind ? pair(11, label + '観測時の風向', '') : []),
    { index: time, label: label + '起時(時)' },
    { index: time + 1, label: label + '起時(分)' },
    { index: time + 2, label: label + '起時の品質情報' },
  ];
}
const fields = {
  predaily: pair(9, '当日の値', '(mm)'),
  snc: pair(9, '現在の積雪の深さ', '(cm)'),
  sndall: snowfallHours.flatMap((hours) => [
    ...pair(21 + snowfallOffset(hours), hours + '時間降雪量 現在値', '(cm)'),
    ...pair(23 + snowfallOffset(hours), hours + '時間降雪量 当日の最大値', '(cm)'),
  ]),
  mxsnc: extreme('当日の最大値', '(cm)'),
  preall: [
    ...[1, ...snowfallHours].flatMap((h, i) => pair(25 + 4 * i, h + '時間降水量 現在値', '(mm)')),
    ...pair(53, '日降水量 当日の値', '(mm)'),
  ],
  mxtemsadext: extreme('当日の最高気温', '(°C)'),
  mntemsadext: extreme('当日の最低気温', '(°C)'),
  mxwsp: extreme('当日の最大値', '(m/s)', true),
  gust: extreme('当日の最大値', '(m/s)', true),
};

const decoder = new TextDecoder('shift_jis', { fatal: true, ignoreBOM: false });
const common = [
  '観測所番号',
  '都道府県',
  '地点',
  '国際地点番号',
  ...['年', '月', '日', '時', '分'].map((unit) => `現在時刻(${unit})`),
];

export const validCsv = (quality: unknown) => quality === 8 || quality === 5 || quality === 4;

export const csvDirections = [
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

export function csvNumber(
  kind: Kind | 'predaily' | 'smsnd',
  stationId: string,
  label: string,
  raw: string,
  issues: JmaIssue[],
  previous?: string,
) {
  if (raw === '') return null;
  const value = Number(raw);
  const quality = label.endsWith('品質情報');
  if (!/^[+-]?\d+(\.\d+)?$/.test(raw) || !Number.isFinite(value) || (quality && !Number.isSafeInteger(value))) {
    issues.push({ stationId, element: kind + '.' + label, reason: 'format', raw });
    return null;
  }
  let outside = false;
  if (quality) outside = !validCsv(value) && ![0, 1, 2, 3].includes(value);
  else if (label.endsWith('起時(時)')) outside = !Number.isInteger(value) || value < 0 || value > 24;
  else if (label.endsWith('起時(分)'))
    outside = !Number.isInteger(value) || value < 0 || value > 59 || (Number(previous) === 24 && value !== 0);
  else if (kind === 'snc' || kind === 'mxsnc' || kind === 'sndall' || kind === 'smsnd')
    outside = !Number.isSafeInteger(value) || value < 0;
  else if (kind !== 'mxtemsadext' && kind !== 'mntemsadext') outside = value < 0;
  if (outside) issues.push({ stationId, element: kind + '.' + label, reason: quality ? 'quality' : 'range', raw });
  return value;
}

export function parseCsv(
  kind: Kind,
  bytes: ArrayBuffer,
  hour: number,
  stations: Set<string>,
  issues: JmaIssue[] = [],
): FileRows {
  const date = new Date(hour + JST).toISOString();
  const previous = new Date(hour + JST - DAY).toISOString();
  const hourOfDay = date.slice(11, 13);
  const stamps = [date.slice(0, 10).replaceAll('-', ',') + ',' + hourOfDay + ',00'];
  if (hourOfDay === '00') stamps.push(previous.slice(0, 10).replaceAll('-', ',') + ',24,00');
  return parseRows(kind, bytes, stations, stamps, kind === 'snc', issues);
}

export function parseDailyCsv(
  kind: DailyCsvKind,
  bytes: ArrayBuffer,
  day: number,
  stations: Set<string>,
  issues: JmaIssue[] = [],
): FileRows {
  const date = new Date(day + JST).toISOString().slice(0, 10).replaceAll('-', ',');
  return parseRows(kind, bytes, stations, [date + ',,', date + ',24,00'], kind === 'mxsnc', issues);
}

function parseRows(
  kind: Kind | 'predaily',
  bytes: ArrayBuffer,
  stations: Set<string>,
  stamps: string[],
  keepWmo: boolean,
  issues: JmaIssue[],
): FileRows {
  const lines = decoder.decode(bytes).trimEnd().split(/\r?\n/);
  const header = lines[0]
    .normalize('NFKC')
    .replace(/\d{1,2}日(?=の)/g, '当日')
    .split(',');
  if (
    common.some((label, i) => header[i]?.replace('観測時刻', '現在時刻') !== label) ||
    fields[kind].some(({ index, label }) => header[index] !== label)
  ) {
    throw new Error(`${kind}: unexpected JMA CSV columns`);
  }
  if (lines.length < 2) throw new Error(`${kind}: empty CSV`);
  const rows: FileRows = new Map();
  const columns = fields[kind].at(-1)!.index + 1;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const cells = line.split(',', columns);
    const id = cells[0];
    if (cells.length < columns || !/^\d{5}$/.test(id) || rows.has(id)) {
      issues.push({ stationId: /^\d{5}$/.test(id) ? id : '', element: kind + '.row', reason: 'format', raw: line });
      continue;
    }
    if (!stamps.includes(cells.slice(4, 9).join(','))) {
      throw new Error(`${kind}: wrong observation time in row ${i}`);
    }
    if (!stations.has(id)) continue;
    const values = fields[kind].map(({ index, label }) => {
      const value = cells[index];
      if (label.endsWith('の風向')) {
        if (!value) return null;
        if (value !== '風向不定' && !csvDirections.includes(value)) {
          // Keep unfamiliar labels. Quarantine runaway text before it can overflow a station group in D1.
          const oversized = value.length > 64;
          issues.push({
            stationId: id,
            element: kind + '.' + label,
            reason: oversized ? 'format' : 'range',
            raw: value,
          });
          if (oversized) return null;
        }
        return value;
      }
      return csvNumber(kind, id, label, value, issues, cells[index - 1]);
    });
    // A JMA surface station may report an observed absence of snow with a blank
    // depth and a valid quality flag. Keep its international number for that distinction.
    if (keepWmo) values.push(values[0] === null && cells[9] !== '' ? null : cells[3] || null);
    rows.set(id, values);
  }
  if (!rows.size) throw new Error(`${kind}: no matching stations in national CSV`);
  return rows;
}

function measure(file: ParsedFile, id: string, offset: number): SnowMeasurement {
  const cells = file.rows?.get(id);
  const value = cells?.[offset] ?? null;
  const quality = cells?.[offset + 1] ?? null;
  if (typeof value === 'string' || typeof quality === 'string')
    throw new Error(`${file.kind}: invalid snow measurement for ${id}`);
  let state: MetricState = 'observed';
  if (file.rows === null) state = 'out_of_season';
  else if (quality === 0) state = 'not_observed';
  else if ((file.kind === 'snc' || file.kind === 'mxsnc') && value === null && cells?.at(-1) && validCsv(quality)) {
    state = 'no_phenomenon';
  } else if (value === null || !validCsv(quality)) state = 'missing';
  return { value, quality, state };
}

export function dailySnowRows(stations: Set<string>, maxDepth: ParsedFile, snowfall: ParsedFile) {
  return Array.from(stations, (stationId) => {
    const depth = measure(maxDepth, stationId, 0);
    const max24h = measure(snowfall, stationId, snowfallOffset(24) + 2);
    return [stationId, depth.value, depth.quality, depth.state, max24h.value, max24h.quality, max24h.state];
  });
}

export function observationRows(stations: Set<string>, files: ParsedFile[]): NormalizedObservation[] {
  const depth = files.find((file) => file.kind === 'snc');
  const snowfall = files.find((file) => file.kind === 'sndall');
  if (!depth || !snowfall) throw new Error('incomplete snow products');
  const extraFiles = files.filter((file) => file.kind !== 'snc');
  return Array.from(stations, (stationId) => ({
    stationId,
    snowDepth: measure(depth, stationId, 0),
    snowfall24h: measure(snowfall, stationId, snowfallOffset(24)),
    extras: Object.fromEntries(extraFiles.map((file) => [file.kind, file.rows?.get(stationId) ?? null] as const)),
  }));
}
