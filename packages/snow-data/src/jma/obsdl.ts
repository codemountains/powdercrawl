import { HOUR, JST, jstDayStart } from './source.ts';

export interface ObsdlStation {
  id: string;
  obsdlId: string;
  area: string;
  name: string;
}

export interface ObsdlReading {
  value: number | null;
  quality: number;
  homogeneity: number | null;
  noPhenomenon?: 0 | 1 | null;
}

export interface ObsdlHour {
  weather: ObsdlReading;
  relativeHumidity: ObsdlReading;
  sunshineDuration: ObsdlReading;
}

const downloadUrl = 'https://www.data.jma.go.jp/risk/obsdl/show/table';
const decoder = new TextDecoder('shift_jis', { fatal: true, ignoreBOM: false });

function validateSelection(day: number, stations: readonly ObsdlStation[]) {
  if (!Number.isSafeInteger(day) || jstDayStart(day) !== day) throw new Error('obsdl: expected a JST reporting date');
  if (
    !stations.length ||
    new Set(stations.map((station) => station.id)).size !== stations.length ||
    new Set(stations.map((station) => station.obsdlId)).size !== stations.length ||
    new Set(stations.map((station) => station.area + '/' + station.name)).size !== stations.length
  ) {
    throw new Error('obsdl: expected unique station IDs and area/name pairs');
  }
}

export function obsdlRequest(day: number, stations: readonly ObsdlStation[]): Request {
  validateSelection(day, stations);
  const date = new Date(day + JST);
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1);
  const dayOfMonth = String(date.getUTCDate());
  const body = new URLSearchParams({
    stationNumList: JSON.stringify(stations.map((station) => station.obsdlId)),
    elementNumList: JSON.stringify([
      ['703', ''],
      ['605', ''],
      ['401', ''],
    ]),
    ymdList: JSON.stringify([year, year, month, month, dayOfMonth, dayOfMonth]),
    aggrgPeriod: '9', // Hourly values for the selected reporting day.
    interAnnualType: '1',
    jikantaiFlag: '0',
    jikantaiList: '[1,24]',
    option: '{"list":["obs"],"nyear":0}',
    downloadFlag: 'true',
    fukenFlag: '1', // Include the area header to disambiguate identically named stations.
    rmkFlag: '1',
    disconnectFlag: '1',
    csvFlag: '1',
    ymdLiteral: '1',
    kijiFlag: '0',
    youbiFlag: '0',
  });
  return new Request(downloadUrl, { method: 'POST', body });
}

function numberOrNull(cell: string): number | null {
  if (cell === '') return null;
  const number = Number(cell);
  if (!/^\d+(\.\d+)?$/.test(cell) || !Number.isFinite(number)) throw new Error('obsdl: invalid number ' + cell);
  return number;
}

function reading(row: string[], column: number, withPhenomenon = false): ObsdlReading {
  const qualityColumn = column + (withPhenomenon ? 2 : 1);
  const quality = row[qualityColumn];
  // JMA distinguishes a failed extraction (blank quality) from missing/unsupported readings (1/0).
  if (!/^[012458]$/.test(quality)) throw new Error('obsdl: missing or invalid quality information');
  const cell: ObsdlReading = {
    value: numberOrNull(row[column]),
    quality: Number(quality),
    homogeneity: numberOrNull(row[qualityColumn + 1]),
  };
  if (withPhenomenon) {
    const flag = numberOrNull(row[column + 1]);
    if (flag !== null && flag !== 0 && flag !== 1) throw new Error('obsdl: invalid no-phenomenon flag');
    cell.noPhenomenon = flag;
  }
  return cell;
}

function checkHour(stamp: string, hour: number) {
  const date = new Date(hour + JST);
  const parts = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):00:00$/.exec(stamp);
  if (
    !parts ||
    Number(parts[1]) !== date.getUTCFullYear() ||
    Number(parts[2]) !== date.getUTCMonth() + 1 ||
    Number(parts[3]) !== date.getUTCDate() ||
    Number(parts[4]) !== date.getUTCHours()
  ) {
    throw new Error('obsdl: unexpected observation hour ' + stamp);
  }
}

/** Returns ordered readings for hours 1–24 JST by Powdercrawl station ID. */
export function parseObsdl(
  bytes: ArrayBuffer,
  day: number,
  stations: readonly ObsdlStation[],
): Map<string, ObsdlHour[]> {
  validateSelection(day, stations);
  const [downloaded, blank, ...lines] = decoder.decode(bytes).trimEnd().split(/\r?\n/);
  if (!downloaded.startsWith('ダウンロードした時刻：') || blank !== '' || lines.length !== 28) {
    throw new Error('obsdl: expected four header rows and 24 hourly rows');
  }
  const [areas, names, elements, fields, ...rows] = lines.map((line) => line.split(','));
  const width = fields.length;
  if (
    areas[0] !== '' ||
    names[0] !== '' ||
    elements[0] !== '年月日時' ||
    fields[0] !== '' ||
    [areas, names, elements, ...rows].some((line) => line.length !== width)
  ) {
    throw new Error('obsdl: invalid CSV header or row width');
  }
  for (const [index, row] of rows.entries()) checkHour(row[0], day + (index + 1) * HOUR);

  const byLocation = new Map(stations.map((station) => [station.area + '/' + station.name, station]));
  const result = new Map<string, ObsdlHour[]>();
  let column = 1;
  while (column < width) {
    const station = byLocation.get(areas[column] + '/' + names[column]);
    if (!station || result.has(station.id)) throw new Error('obsdl: unknown or duplicate station in CSV header');
    const start = column;
    // The sunshine column at a JMA surface observatory has an additional occurrence flag.
    const sunshineFlag = station.obsdlId.startsWith('s');
    for (const element of ['天気', '相対湿度(％)', '日照時間(時間)']) {
      const columns =
        element === '日照時間(時間)' && sunshineFlag
          ? ['', '現象なし情報', '品質情報', '均質番号']
          : ['', '品質情報', '均質番号'];
      for (const field of columns) {
        if (
          areas[column] !== station.area ||
          names[column] !== station.name ||
          elements[column] !== element ||
          fields[column] !== field
        ) {
          throw new Error('obsdl: unexpected CSV columns for ' + station.id + ' ' + element);
        }
        column++;
      }
    }
    result.set(
      station.id,
      rows.map((row) => ({
        weather: reading(row, start),
        relativeHumidity: reading(row, start + 3),
        sunshineDuration: reading(row, start + 6, sunshineFlag),
      })),
    );
  }
  if (result.size !== stations.length) throw new Error('obsdl: incomplete station coverage');
  return result;
}
