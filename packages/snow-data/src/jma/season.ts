import { csvNumber, type MetricState, validCsv } from './csv.ts';
import type { JmaIssue } from './issues.ts';
import { morningReleaseHour } from './release-slots.ts';
import { DAY, HOUR, JST, jma } from './source.ts';

const collectionTime = morningReleaseHour * HOUR + 15 * 60_000;

export function expectedSeasonDate(now: number) {
  return new Date(now + JST - collectionTime - DAY).toISOString().slice(0, 10);
}

export function seasonSourceUrl(endDate: string) {
  return jma + 'snc_rct/alltable/smsnd_sm' + endDate.slice(5).replace('-', '') + '.csv';
}

const header = [
  '観測所番号',
  '都道府県',
  '地点',
  '国際地点番号',
  '観測時刻(年)',
  '観測時刻(月)',
  '観測時刻(日)',
  '観測時刻(時)',
  '観測時刻(分)',
  '累積降雪量（cm）',
  '累積降雪量の品質情報',
  '起算年',
  '起算月',
  '起算日',
];

export interface SeasonReading {
  stationId: string;
  startDate: string | null;
  value: number | null;
  quality: number | null;
  state: MetricState;
}

function csvDate(year: string, month: string, date: string) {
  if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month) || !/^\d{1,2}$/.test(date)) {
    return null;
  }
  const iso = [year, month.padStart(2, '0'), date.padStart(2, '0')].join('-');
  const epoch = Date.parse(iso);
  if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

export function parseSeason(
  bytes: ArrayBuffer,
  endDate: string,
  stations: Set<string>,
  issues: JmaIssue[] = [],
): SeasonReading[] {
  const lines = new TextDecoder('shift_jis', { fatal: true, ignoreBOM: false }).decode(bytes).trimEnd().split(/\r?\n/);
  const fields = lines[0].split(',');
  if (!header.every((name, i) => fields[i] === name)) throw new Error('smsnd: unexpected JMA CSV columns');
  const readings: SeasonReading[] = [];
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const id = cells[0];
    if (cells.length < header.length || !/^\d{5}$/.test(id) || seen.has(id)) {
      issues.push({ stationId: /^\d{5}$/.test(id) ? id : '', element: 'smsnd.row', reason: 'format', raw: line });
      continue;
    }
    const endOfDay = (cells[7] === '' && cells[8] === '') || (cells[7] === '24' && cells[8] === '00');
    if (csvDate(cells[4], cells[5], cells[6]) !== endDate || !endOfDay) {
      throw new Error('smsnd: wrong observation date');
    }
    if (!stations.has(id)) continue;
    seen.add(id);
    const value = csvNumber('smsnd', id, header[9], cells[9], issues);
    const quality = csvNumber('smsnd', id, header[10], cells[10], issues);
    const start = cells.slice(11, 14);
    const startDate = csvDate(start[0], start[1], start[2]);
    if (startDate ? startDate > endDate : value !== null || start.some(Boolean)) {
      issues.push({ stationId: id, element: 'smsnd.startDate', reason: 'format', raw: start });
      readings.push({ stationId: id, startDate: null, value, quality, state: 'missing' });
      continue;
    }
    let state: MetricState = 'observed';
    if (quality === 0) state = 'not_observed';
    else if (value === null || !validCsv(quality)) {
      state = cells[9] === '' && cells[3] && validCsv(quality) ? 'no_phenomenon' : 'missing';
    }
    readings.push({ stationId: id, startDate, value, quality, state });
  }
  if (!readings.length) throw new Error('smsnd: no matching snow stations');
  return readings;
}
