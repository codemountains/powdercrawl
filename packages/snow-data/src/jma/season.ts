import type { MetricState } from './csv.ts';
import { morningReleaseHour } from './release-slots.ts';
import { DAY, HOUR, JST, jma } from './source.ts';

const collectionTime = morningReleaseHour * HOUR + 15 * 60_000;

// The 05:15 JST collection publishes the official total through yesterday.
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
    throw new Error('smsnd: invalid CSV date');
  }
  const iso = [year, month.padStart(2, '0'), date.padStart(2, '0')].join('-');
  const epoch = Date.parse(iso);
  if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0, 10) !== iso)
    throw new Error('smsnd: invalid CSV date');
  return iso;
}

export function parseSeason(bytes: ArrayBuffer, endDate: string, stations: Set<string>): SeasonReading[] {
  const lines = new TextDecoder('shift_jis', { fatal: true, ignoreBOM: false }).decode(bytes).trimEnd().split(/\r?\n/);
  const fields = lines[0].split(',');
  if (!header.every((name, i) => fields[i] === name)) throw new Error('smsnd: unexpected JMA CSV columns');
  const readings: SeasonReading[] = [];
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const id = cells[0];
    if (cells.length < header.length || !/^\d{5}$/.test(id)) throw new Error('smsnd: invalid station row');
    if (csvDate(cells[4], cells[5], cells[6]) !== endDate || cells[7] || cells[8]) {
      throw new Error('smsnd: wrong observation date');
    }
    if (!stations.has(id)) continue;
    if (seen.has(id)) throw new Error('smsnd: duplicate station ' + id);
    seen.add(id);
    if (!/^\d*$/.test(cells[9]) || !/^[0123458]?$/.test(cells[10]))
      throw new Error('smsnd: invalid value or quality for ' + id);
    const value = cells[9] === '' ? null : Number(cells[9]);
    const quality = cells[10] === '' ? null : Number(cells[10]);
    if (value !== null && !Number.isSafeInteger(value)) throw new Error('smsnd: invalid snowfall for ' + id);
    const startDate = cells.slice(11, 14).some(Boolean) ? csvDate(cells[11], cells[12], cells[13]) : null;
    if ((value !== null && !startDate) || (startDate !== null && startDate > endDate)) {
      throw new Error('smsnd: invalid accumulation period for ' + id);
    }
    let state: MetricState = 'observed';
    if (quality === 0) state = 'not_observed';
    else if (value === null) {
      // JMA uses “--” at surface observatories to distinguish no snowfall from a measured zero.
      state = cells[3] && (quality === 4 || quality === 5 || quality === 8) ? 'no_phenomenon' : 'missing';
    }
    readings.push({ stationId: id, startDate, value, quality, state });
  }
  if (!readings.length) throw new Error('smsnd: no matching snow stations');
  return readings;
}
